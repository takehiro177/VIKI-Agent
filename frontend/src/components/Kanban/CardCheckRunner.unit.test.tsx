// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present
// under Vitest, which runs tests through Node, not a bundled browser.
import { createHash } from "node:crypto";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotCardRun, BotRow, BotsApi } from "../../clients/messaging/botsApi";
import type { VaultApi, VaultMetadataItem } from "../../state/vaultApi";
import { TEAM } from "../Bots/team";
import {
  CardCheckRunner,
  type CardCheckRunnerProps,
  CHECK_RETRY_MS,
  type CheckLaunchResult,
  type PublishLaunchResult,
} from "./CardCheckRunner";
import type { CardCopyState } from "./cardPublishes";
import { kanbanLanes } from "./kanbanCards";

// A spy over the real `kanbanLanes`, the first step of the runner's memoized work.
vi.mock("./kanbanCards", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./kanbanCards")>();
  return { ...actual, kanbanLanes: vi.fn(actual.kanbanLanes) };
});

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
const REF = "kanban/check-me.md";
const OTHER_REF = "kanban/second.md";
const MODIFIED_S = Math.floor(Date.parse("2026-11-20T10:00:00.000Z") / 1000);
const LINE = "- 2026-11-20 · engineer · review · this card · ready for review · none";
const OTHER_LINE = "- 2026-11-20 · engineer · review · this card · second one ready · none";
const keyOf = (line: string): string =>
  createHash("sha256").update(new TextEncoder().encode(line)).digest("hex");

type Launch = CardCheckRunnerProps["launch"];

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

/** A card file: front matter, then `## Check` (only with a verdict), then `## Handoff` (only with
 * a line). */
function cardSource(handoff: string | null, verdict: "PASS" | "FAIL" | null = null): string {
  return (
    "---\ntype: card\nstatus: review\nmodified: 2026-11-20\n---\n\n" +
    "## Summary\nWhat: Ship the thing.\n\n" +
    (verdict === null ? "" : `## Check\nFindings.\nVerdict: ${verdict}\n\n`) +
    (handoff === null ? "" : `## Handoff\n${handoff}\n`)
  );
}

function metadataItem(ref: string): VaultMetadataItem {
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
      tags: ["owner/engineer"],
      type: "card",
      status: "review",
    },
  };
}

/** The vault listing of `refs`, each at `MODIFIED_S`. */
function listingOf(refs: readonly string[], over: { partial?: boolean; omitted?: number } = {}) {
  return {
    entries: refs.map((ref) => ({ ref, modified: MODIFIED_S })),
    partial: over.partial ?? false,
    partial_reasons: over.partial ? ["deadline"] : [],
    omitted: over.omitted ?? 0,
  };
}

/** A vault whose kanban/ holds review cards, each listed at `MODIFIED_S`. */
function vault(
  cards: { ref: string; source: string }[],
  over: { partial?: boolean; omitted?: number; note?: VaultApi["note"] } = {},
) {
  return {
    entries: vi.fn(async () =>
      listingOf(
        cards.map(({ ref }) => ref),
        over,
      ),
    ),
    metadata: vi.fn(async (_id: string, refs: readonly string[]) => ({
      items: refs.map(metadataItem),
      partial: false,
      partial_reasons: [],
      read_bytes: refs.length,
      omitted: 0,
    })),
    note:
      over.note ??
      vi.fn(async (_id: string, ref: string) => ({
        note: {
          source: cards.find((card) => card.ref === ref)?.source ?? "",
          sha256: "a".repeat(64),
        },
      })),
  };
}

const seatProfileId = (seat: string): string => TEAM.find((s) => s.seat === seat)?.profileId ?? "";
function botRow(name: string, profileId: string, cardRuns: BotCardRun[] = []): BotRow {
  return {
    bot_id: `bot-${name}`,
    profile_id: profileId,
    workspace_id: WORKSPACE,
    profile: {
      revision: 1,
      archived: false,
      identity: { name, purpose: "", avatar_asset_id: null, accent: "blue", shape: "circle" },
    },
    card_runs: cardRuns,
  } as BotRow;
}
const VERIFIER = botRow("Verifier", seatProfileId("verifier"));
const ENGINEER = botRow("Engineer", seatProfileId("engineer"));

const scheduler = { state: "running", attended: true, paused: false } as const;
function botsOf(bots: BotRow[]): Pick<BotsApi, "list"> {
  return { list: vi.fn(async () => ({ bots, scheduler })) };
}

function props(
  over: Partial<CardCheckRunnerProps> & Pick<CardCheckRunnerProps, "api" | "botsApi" | "launch">,
): CardCheckRunnerProps {
  return { workspaceId: WORKSPACE, changes: 0, online: true, ...over };
}

describe("CardCheckRunner publish", () => {
  const PROJECT = "project-1";
  const COPY: CardCopyState = { workspaceId: PROJECT, openPr: false, merged: false, closed: false };
  const PASS_RUN = (key: string, ref = REF): BotCardRun => ({
    ref,
    kind: "check",
    review_key: key,
    fixes: 0,
    state: "ended",
    started_at: "2026-11-20T09:00:00.000Z",
    ended_at: "2026-11-20T09:05:00.000Z",
  });
  const passedBots = (key: string, ref = REF): BotRow[] => [
    botRow("Verifier", seatProfileId("verifier"), [PASS_RUN(key, ref)]),
    ENGINEER,
  ];
  const passedCard = (line = LINE): { ref: string; source: string } => ({
    ref: REF,
    source: cardSource(line, "PASS"),
  });
  type Publish = NonNullable<CardCheckRunnerProps["publish"]>["launch"];

  function publishProps(
    launch: Publish,
    over: Partial<NonNullable<CardCheckRunnerProps["publish"]>> = {},
  ): NonNullable<CardCheckRunnerProps["publish"]> {
    return { autoIds: new Set([PROJECT]), copyOf: () => COPY, launch, ...over };
  }

  it("publishes a passed card of a switched-on project, with the check launch untouched", async () => {
    const api = vault([passedCard()]);
    const botsApi = botsOf(passedBots(keyOf(LINE)));
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const publish = vi.fn<Publish>().mockResolvedValue("started");
    render(
      <CardCheckRunner {...props({ api, botsApi, launch, publish: publishProps(publish) })} />,
    );
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "publish", ref: REF, reviewKey: keyOf(LINE) }),
      expect.any(AbortSignal),
    );
    await flush();
    expect(publish).toHaveBeenCalledTimes(1);
    expect(launch).not.toHaveBeenCalled();
  });

  it("without the publish prop a passed card starts nothing", async () => {
    const api = vault([passedCard()]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    render(
      <CardCheckRunner {...props({ api, botsApi: botsOf(passedBots(keyOf(LINE))), launch })} />,
    );
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    expect(launch).not.toHaveBeenCalled();
  });

  it("asks the check first, then the publish, one launch at a time", async () => {
    const api = vault([{ ref: OTHER_REF, source: cardSource(OTHER_LINE) }, passedCard()]);
    const botsApi = botsOf(passedBots(keyOf(LINE)));
    const order: string[] = [];
    const checkDone = deferred<CheckLaunchResult>();
    const launch = vi.fn<Launch>(async (action) => {
      order.push(`check:${action.ref}`);
      return checkDone.promise;
    });
    const publish = vi.fn<Publish>(async (action) => {
      order.push(`publish:${action.ref}`);
      return "started";
    });
    render(
      <CardCheckRunner {...props({ api, botsApi, launch, publish: publishProps(publish) })} />,
    );
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    await flush();
    expect(publish).not.toHaveBeenCalled();
    await act(async () => checkDone.resolve("started"));
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    expect(order).toEqual([`check:${OTHER_REF}`, `publish:${REF}`]);
  });

  it("a card whose project is not switched on, or whose PR is open, merged or closed, publishes nothing", async () => {
    const api = vault([passedCard()]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const publish = vi.fn<Publish>().mockResolvedValue("started");
    const botsApi = botsOf(passedBots(keyOf(LINE)));
    const off = render(
      <CardCheckRunner
        {...props({
          api,
          botsApi,
          launch,
          publish: publishProps(publish, { autoIds: new Set() }),
        })}
      />,
    );
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    off.unmount();
    for (const state of [{ openPr: true }, { merged: true }, { closed: true }]) {
      const view = render(
        <CardCheckRunner
          {...props({
            api,
            botsApi: botsOf(passedBots(keyOf(LINE))),
            launch,
            publish: publishProps(publish, { copyOf: () => ({ ...COPY, ...state }) }),
          })}
        />,
      );
      await flush();
      view.unmount();
    }
    expect(publish).not.toHaveBeenCalled();
  });

  it("starts nothing offline, and nothing while no Bot holds the Verifier seat", async () => {
    const api = vault([passedCard()]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const publish = vi.fn<Publish>().mockResolvedValue("started");
    const view = render(
      <CardCheckRunner
        {...props({
          api,
          botsApi: botsOf(passedBots(keyOf(LINE))),
          launch,
          online: false,
          publish: publishProps(publish),
        })}
      />,
    );
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    expect(publish).not.toHaveBeenCalled();
    view.unmount();

    const former = botRow("QA", "00000000-0000-4000-8000-0000000000aa", [PASS_RUN(keyOf(LINE))]);
    render(
      <CardCheckRunner
        {...props({
          api,
          botsApi: botsOf([former, ENGINEER]),
          launch,
          publish: publishProps(publish),
        })}
      />,
    );
    await flush();
    expect(publish).not.toHaveBeenCalled();
  });

  it("a refused publish is not asked again for the same review key, even after a remount", async () => {
    const api = vault([passedCard()]);
    let bots = passedBots(keyOf(LINE));
    const botsApi: Pick<BotsApi, "list"> = { list: vi.fn(async () => ({ bots, scheduler })) };
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const publish = vi.fn<Publish>().mockResolvedValue("refused");
    const view = render(
      <CardCheckRunner {...props({ api, botsApi, launch, publish: publishProps(publish) })} />,
    );
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    view.rerender(
      <CardCheckRunner
        {...props({ api, botsApi, launch, changes: 1, publish: publishProps(publish) })}
      />,
    );
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(2));
    await flush();
    expect(publish).toHaveBeenCalledTimes(1);
    view.unmount();
    render(
      <CardCheckRunner {...props({ api, botsApi, launch, publish: publishProps(publish) })} />,
    );
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(3));
    await flush();
    expect(publish).toHaveBeenCalledTimes(1);

    // A new review key of the same card is asked again.
    const next = vault([passedCard(OTHER_LINE)]);
    bots = passedBots(keyOf(OTHER_LINE));
    render(
      <CardCheckRunner
        {...props({
          api: next,
          botsApi,
          launch,
          publish: publishProps(publish),
        })}
      />,
    );
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
    expect(publish.mock.calls[1]?.[0].reviewKey).toBe(keyOf(OTHER_LINE));
  });

  it("a failed or a thrown publish is not asked again either", async () => {
    for (const settle of [
      vi.fn<Publish>().mockResolvedValue("failed"),
      vi.fn<Publish>().mockRejectedValue(new Error("boom")),
    ]) {
      const api = vault([passedCard()]);
      const botsApi = botsOf(passedBots(keyOf(LINE)));
      const launch = vi.fn<Launch>().mockResolvedValue("started");
      const view = render(
        <CardCheckRunner {...props({ api, botsApi, launch, publish: publishProps(settle) })} />,
      );
      await waitFor(() => expect(settle).toHaveBeenCalledTimes(1));
      view.rerender(
        <CardCheckRunner
          {...props({ api, botsApi, launch, changes: 1, publish: publishProps(settle) })}
        />,
      );
      await waitFor(() => expect(api.note).toHaveBeenCalledTimes(2));
      await flush();
      expect(settle).toHaveBeenCalledTimes(1);
      view.unmount();
    }
  });

  it("a busy publish is tried again on the next read, not at once on the same one", async () => {
    const api = vault([passedCard()]);
    const botsApi = botsOf(passedBots(keyOf(LINE)));
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const publish = vi.fn<Publish>().mockResolvedValueOnce("busy").mockResolvedValue("started");
    const view = render(
      <CardCheckRunner {...props({ api, botsApi, launch, publish: publishProps(publish) })} />,
    );
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    await flush();
    expect(publish).toHaveBeenCalledTimes(1);

    view.rerender(
      <CardCheckRunner
        {...props({ api, botsApi, launch, changes: 1, publish: publishProps(publish) })}
      />,
    );
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
    view.rerender(
      <CardCheckRunner
        {...props({ api, botsApi, launch, changes: 2, publish: publishProps(publish) })}
      />,
    );
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(3));
    await flush();
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it("a busy publish is tried again after CHECK_RETRY_MS while the same read stays fresh", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const api = vault([passedCard()]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const publish = vi.fn<Publish>().mockResolvedValueOnce("busy").mockResolvedValue("started");
    render(
      <CardCheckRunner
        {...props({
          api,
          botsApi: botsOf(passedBots(keyOf(LINE))),
          launch,
          publish: publishProps(publish),
        })}
      />,
    );
    await flush();
    expect(publish).toHaveBeenCalledTimes(1);
    await advance(CHECK_RETRY_MS - 1);
    expect(publish).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(publish).toHaveBeenCalledTimes(2);
    await advance(CHECK_RETRY_MS);
    expect(publish).toHaveBeenCalledTimes(2);
  });

  it("a held publish stops the other publishes on that read, and is asked again on the next", async () => {
    const api = vault([passedCard(), { ref: OTHER_REF, source: cardSource(OTHER_LINE, "PASS") }]);
    const botsApi = botsOf([
      botRow("Verifier", seatProfileId("verifier"), [PASS_RUN(keyOf(LINE))]),
      botRow("Reviewer", "00000000-0000-4000-8000-0000000000bb", [
        PASS_RUN(keyOf(OTHER_LINE), OTHER_REF),
      ]),
      ENGINEER,
    ]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const publish = vi.fn<Publish>().mockResolvedValueOnce("held").mockResolvedValue("started");
    const view = render(
      <CardCheckRunner {...props({ api, botsApi, launch, publish: publishProps(publish) })} />,
    );
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    await flush();
    expect(publish).toHaveBeenCalledTimes(1);
    const first = publish.mock.calls[0]?.[0].ref;

    view.rerender(
      <CardCheckRunner
        {...props({ api, botsApi, launch, changes: 1, publish: publishProps(publish) })}
      />,
    );
    // The held card goes first again, then the one the hold had stopped.
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(3));
    expect(publish.mock.calls[1]?.[0].ref).toBe(first);
    expect(publish.mock.calls[2]?.[0].ref).not.toBe(first);
  });

  it("a parent re-render with equal inputs does not redo the memoized work", async () => {
    const api = vault([passedCard()]);
    const botsApi = botsOf(passedBots(keyOf(LINE)));
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const publish = vi.fn<Publish>().mockResolvedValue("refused");
    const tree = () => (
      // A fresh publish object, set and copyOf on every render, as a parent builds them inline.
      <CardCheckRunner
        {...props({
          api,
          botsApi,
          launch,
          publish: publishProps(publish, { autoIds: new Set([PROJECT]), copyOf: () => COPY }),
        })}
      />
    );
    const view = render(tree());
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    await flush();
    const lanes = vi.mocked(kanbanLanes);
    const before = lanes.mock.calls.length;
    for (let i = 0; i < 3; i++) {
      view.rerender(tree());
      await flush();
    }
    expect(lanes.mock.calls.length).toBe(before);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("a copyOf answer that changes between renders still leads to one publish", async () => {
    const api = vault([passedCard()]);
    const botsApi = botsOf(passedBots(keyOf(LINE)));
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const publish = vi.fn<Publish>().mockResolvedValue("started");
    // The pull request is not read yet: no copy.
    const view = render(
      <CardCheckRunner
        {...props({ api, botsApi, launch, publish: publishProps(publish, { copyOf: () => null }) })}
      />,
    );
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    expect(publish).not.toHaveBeenCalled();
    // The read lands: same read, same Bots, a new answer from copyOf.
    view.rerender(
      <CardCheckRunner
        {...props({ api, botsApi, launch, publish: publishProps(publish, { copyOf: () => COPY }) })}
      />,
    );
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    view.rerender(
      <CardCheckRunner
        {...props({ api, botsApi, launch, publish: publishProps(publish, { copyOf: () => COPY }) })}
      />,
    );
    await flush();
    expect(publish).toHaveBeenCalledTimes(1);
    expect(api.note).toHaveBeenCalledTimes(1);
  });

  it("unmounting aborts the in-flight publish and asks nothing more", async () => {
    const api = vault([passedCard()]);
    const first = deferred<PublishLaunchResult>();
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const publish = vi.fn<Publish>().mockReturnValue(first.promise);
    const view = render(
      <CardCheckRunner
        {...props({
          api,
          botsApi: botsOf(passedBots(keyOf(LINE))),
          launch,
          publish: publishProps(publish),
        })}
      />,
    );
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
    const signal = publish.mock.calls[0]?.[1];
    expect(signal?.aborted).toBe(false);
    view.unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => first.resolve("busy"));
    await flush();
    expect(publish).toHaveBeenCalledTimes(1);
  });
});

describe("CardCheckRunner", () => {
  it("a replacement Verifier can try an unfinished handoff once in the same window", async () => {
    const api = vault([{ ref: REF, source: cardSource(LINE) }]);
    const replacement = botRow("New verifier", seatProfileId("verifier"));
    let bots = [VERIFIER, ENGINEER];
    const botsApi: Pick<BotsApi, "list"> = { list: vi.fn(async () => ({ bots, scheduler })) };
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const view = render(<CardCheckRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    await flush();
    bots = [replacement, ENGINEER];
    view.rerender(<CardCheckRunner {...props({ api, botsApi, launch, changes: 1 })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(2));
    await flush();
    expect(launch.mock.calls.map(([action]) => action.bot.bot_id)).toEqual([
      VERIFIER.bot_id,
      replacement.bot_id,
    ]);
    view.rerender(<CardCheckRunner {...props({ api, botsApi, launch, changes: 2 })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(3));
    await flush();
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it("one review starts one claimed Verifier thread, a second read starts none", async () => {
    const api = vault([{ ref: REF, source: cardSource(LINE) }]);
    const botsApi = botsOf([VERIFIER, ENGINEER]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const view = render(<CardCheckRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    expect(launch).toHaveBeenCalledWith(
      { kind: "check", ref: REF, reviewKey: keyOf(LINE), bot: VERIFIER },
      expect.any(AbortSignal),
    );
    expect(view.container.innerHTML).toBe("");

    view.rerender(<CardCheckRunner {...props({ api, botsApi, launch, changes: 1 })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(botsApi.list).toHaveBeenCalledTimes(2));
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);
    // The review key is cached by line: two reads of the same line hash it once.
    expect(crypto.subtle.digest).toHaveBeenCalledTimes(1);
  });

  it("a busy answer is tried again on the next read, not at once on the same one", async () => {
    const api = vault([{ ref: REF, source: cardSource(LINE) }]);
    const botsApi = botsOf([VERIFIER, ENGINEER]);
    const launch = vi.fn<Launch>().mockResolvedValueOnce("busy").mockResolvedValue("started");
    const view = render(<CardCheckRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);

    view.rerender(<CardCheckRunner {...props({ api, botsApi, launch, changes: 1 })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    expect(launch.mock.calls[1]?.[0]).toEqual({
      kind: "check",
      ref: REF,
      reviewKey: keyOf(LINE),
      bot: VERIFIER,
    });

    view.rerender(<CardCheckRunner {...props({ api, botsApi, launch, changes: 2 })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(3));
    await flush();
    expect(launch).toHaveBeenCalledTimes(2);
  });

  it("a refused claim is not asked again in this window, even after a remount", async () => {
    const api = vault([{ ref: REF, source: cardSource(LINE) }]);
    const botsApi = botsOf([VERIFIER, ENGINEER]);
    const launch = vi.fn<Launch>().mockResolvedValue("refused");
    const view = render(<CardCheckRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    view.rerender(<CardCheckRunner {...props({ api, botsApi, launch, changes: 1 })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(2));
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);

    view.unmount();
    render(<CardCheckRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(3));
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it("starts no second launch while one is in flight, then the next card's", async () => {
    const api = vault([
      { ref: REF, source: cardSource(LINE) },
      { ref: OTHER_REF, source: cardSource(OTHER_LINE) },
    ]);
    const botsApi = botsOf([VERIFIER, ENGINEER]);
    const first = deferred<CheckLaunchResult>();
    const launch = vi.fn<Launch>().mockReturnValueOnce(first.promise).mockResolvedValue("started");
    const view = render(<CardCheckRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    view.rerender(<CardCheckRunner {...props({ api, botsApi, launch, changes: 1 })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(4));
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);

    await act(async () => first.resolve("started"));
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    expect(launch.mock.calls.map(([action]) => action.ref)).toEqual([REF, OTHER_REF]);
  });

  it("starts nothing while no Bot holds the Verifier seat, a send-back included", async () => {
    // A former Verifier renamed off its seat still carries the check that FAILed this key.
    const formerVerifier = botRow("QA", "00000000-0000-4000-8000-0000000000aa", [
      {
        ref: REF,
        kind: "check",
        review_key: keyOf(LINE),
        fixes: 0,
        state: "ended",
        started_at: "2026-11-20T09:00:00.000Z",
        ended_at: "2026-11-20T09:05:00.000Z",
      },
    ]);
    const api = vault([{ ref: REF, source: cardSource(LINE, "FAIL") }]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const unseated = botsOf([formerVerifier, ENGINEER]);
    const view = render(<CardCheckRunner {...props({ api, botsApi: unseated, launch })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(unseated.list).toHaveBeenCalledTimes(1));
    await flush();
    expect(launch).not.toHaveBeenCalled();
    view.unmount();

    // The same read with a Bot in the seat sends the card back to its worker.
    render(
      <CardCheckRunner
        {...props({ api, botsApi: botsOf([VERIFIER, formerVerifier, ENGINEER]), launch })}
      />,
    );
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    expect(launch.mock.calls[0]?.[0]).toEqual({
      kind: "fix",
      ref: REF,
      reviewKey: keyOf(LINE),
      bot: ENGINEER,
    });
  });

  it("starts nothing offline, then the check once the window is back online", async () => {
    const api = vault([{ ref: REF, source: cardSource(LINE) }]);
    const botsApi = botsOf([VERIFIER, ENGINEER]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const view = render(<CardCheckRunner {...props({ api, botsApi, launch, online: false })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    expect(launch).not.toHaveBeenCalled();

    view.rerender(<CardCheckRunner {...props({ api, botsApi, launch, online: true })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
  });

  it("a review card with no Handoff line starts nothing", async () => {
    const api = vault([
      {
        ref: REF,
        source: "---\ntype: card\nstatus: review\ntags: [owner/research]\n---\n\n# Live card\n",
      },
    ]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    render(<CardCheckRunner {...props({ api, botsApi: botsOf([VERIFIER, ENGINEER]), launch })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    expect(launch).not.toHaveBeenCalled();
    expect(crypto.subtle.digest).not.toHaveBeenCalled();
  });

  it("unmounting aborts the in-flight launch and starts nothing more", async () => {
    const api = vault([
      { ref: REF, source: cardSource(LINE) },
      { ref: OTHER_REF, source: cardSource(OTHER_LINE) },
    ]);
    const first = deferred<CheckLaunchResult>();
    const launch = vi.fn<Launch>().mockReturnValueOnce(first.promise).mockResolvedValue("started");
    const view = render(
      <CardCheckRunner {...props({ api, botsApi: botsOf([VERIFIER, ENGINEER]), launch })} />,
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

  it("a launch the unmount cut short is asked again by the next mount", async () => {
    const api = vault([{ ref: REF, source: cardSource(LINE) }]);
    const botsApi = botsOf([VERIFIER, ENGINEER]);
    const cut = deferred<CheckLaunchResult>();
    const launch = vi.fn<Launch>().mockReturnValueOnce(cut.promise).mockResolvedValue("started");
    const view = render(<CardCheckRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    view.unmount();
    await act(async () => cut.resolve("failed"));

    render(<CardCheckRunner {...props({ api, botsApi, launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
    expect(launch.mock.calls[1]?.[0]).toEqual(launch.mock.calls[0]?.[0]);
  });

  it("starts nothing while the read is still reading its bodies", async () => {
    // The first read finds no Verifier; the second seats one but never finishes its body reads,
    // so only the first read's held body is on hand.
    const note = vi
      .fn<VaultApi["note"]>()
      .mockResolvedValueOnce({ note: { source: cardSource(LINE), sha256: "a".repeat(64) } })
      .mockImplementation(() => new Promise<never>(() => {}));
    const api = vault([{ ref: REF, source: cardSource(LINE) }], { note });
    const list = vi
      .fn<BotsApi["list"]>()
      .mockResolvedValueOnce({ bots: [ENGINEER], scheduler })
      .mockResolvedValue({ bots: [VERIFIER, ENGINEER], scheduler });
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const view = render(<CardCheckRunner {...props({ api, botsApi: { list }, launch })} />);
    await waitFor(() => expect(note).toHaveBeenCalledTimes(1));
    await flush();
    view.rerender(<CardCheckRunner {...props({ api, botsApi: { list }, launch, changes: 1 })} />);
    await waitFor(() => expect(note).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    await flush();
    expect(launch).not.toHaveBeenCalled();
  });

  it("a partial listing starts nothing", async () => {
    const api = vault([{ ref: REF, source: cardSource(LINE) }], { partial: true });
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    render(<CardCheckRunner {...props({ api, botsApi: botsOf([VERIFIER, ENGINEER]), launch })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    expect(launch).not.toHaveBeenCalled();
  });

  it("a listing with omitted cards starts nothing", async () => {
    const api = vault([{ ref: REF, source: cardSource(LINE) }], { omitted: 1 });
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    render(<CardCheckRunner {...props({ api, botsApi: botsOf([VERIFIER, ENGINEER]), launch })} />);
    await waitFor(() => expect(api.note).toHaveBeenCalledTimes(1));
    await flush();
    expect(launch).not.toHaveBeenCalled();
  });

  it("a stale read starts nothing until a clean read lands", async () => {
    // Fake timers keep the read loop's own retry from starting a pass between the steps.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const listing = listingOf([REF]);
    const entries = vi
      .fn<VaultApi["entries"]>()
      .mockResolvedValueOnce(listing)
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValue(listing);
    const api = { ...vault([{ ref: REF, source: cardSource(LINE) }]), entries };
    // No Verifier until the read that fails a second time in a row, and so turns stale.
    const list = vi
      .fn<BotsApi["list"]>()
      .mockResolvedValueOnce({ bots: [ENGINEER], scheduler })
      .mockResolvedValueOnce({ bots: [ENGINEER], scheduler })
      .mockResolvedValue({ bots: [VERIFIER, ENGINEER], scheduler });
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    const runner = (changes: number) => (
      <CardCheckRunner {...props({ api, botsApi: { list }, launch, changes })} />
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

  it("a busy answer is tried again after CHECK_RETRY_MS while the same read stays fresh", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const api = vault([{ ref: REF, source: cardSource(LINE) }]);
    const launch = vi.fn<Launch>().mockResolvedValueOnce("busy").mockResolvedValue("started");
    render(<CardCheckRunner {...props({ api, botsApi: botsOf([VERIFIER, ENGINEER]), launch })} />);
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);

    await advance(CHECK_RETRY_MS - 1);
    expect(launch).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(launch.mock.calls[1]?.[0]).toEqual({
      kind: "check",
      ref: REF,
      reviewKey: keyOf(LINE),
      bot: VERIFIER,
    });
    await advance(CHECK_RETRY_MS);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(api.entries).toHaveBeenCalledTimes(1);
  });

  it("a newer read tries a busy action at once and drops the older read's retry", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const api = vault([{ ref: REF, source: cardSource(LINE) }]);
    const botsApi = botsOf([VERIFIER, ENGINEER]);
    const launch = vi
      .fn<Launch>()
      .mockResolvedValueOnce("busy")
      .mockResolvedValueOnce("busy")
      .mockResolvedValue("started");
    const view = render(<CardCheckRunner {...props({ api, botsApi, launch })} />);
    await flush();
    expect(launch).toHaveBeenCalledTimes(1);

    await advance(10_000);
    view.rerender(<CardCheckRunner {...props({ api, botsApi, launch, changes: 1 })} />);
    await flush();
    expect(launch).toHaveBeenCalledTimes(2);
    // The first read's retry would have come now; only the newer read's, 10 s later, is left.
    await advance(CHECK_RETRY_MS - 10_000);
    expect(launch).toHaveBeenCalledTimes(2);
    await advance(10_000);
    expect(launch).toHaveBeenCalledTimes(3);
  });

  // A-12, A-13: the key hashes a card's qualifying Handoff lines (not the Verifier's own seat, and
  // not a non-entry bullet), so a re-review whose new line repeats the last one still gets a key
  // of its own, and the Verifier's verdict under ## Check, or a stray Verifier line in Handoff,
  // leaves the key alone.
  const REREVIEW = `${LINE}\n${LINE}`;
  const firstRound = (fixes: number): BotRow[] => [
    botRow("Verifier", seatProfileId("verifier"), [
      {
        ref: REF,
        kind: "check",
        review_key: keyOf(LINE),
        fixes,
        state: "ended",
        started_at: "2026-11-20T08:00:00.000Z",
        ended_at: "2026-11-20T08:05:00.000Z",
      },
    ]),
    botRow("Engineer", seatProfileId("engineer"), [
      {
        ref: REF,
        kind: "fix",
        review_key: keyOf(LINE),
        fixes,
        state: "ended",
        started_at: "2026-11-20T08:10:00.000Z",
        ended_at: "2026-11-20T09:00:00.000Z",
      },
    ]),
  ];

  it("a re-review that repeats the newest Handoff line gets a new key and is checked", async () => {
    const bots = firstRound(1);
    const api = vault([{ ref: REF, source: cardSource(REREVIEW) }]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    render(<CardCheckRunner {...props({ api, botsApi: botsOf(bots), launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    expect(keyOf(REREVIEW)).not.toBe(keyOf(LINE));
    expect(launch.mock.calls[0]?.[0]).toEqual({
      kind: "check",
      ref: REF,
      reviewKey: keyOf(REREVIEW),
      bot: bots[0],
    });
  });

  it("the re-review's FAIL under ## Check keeps its key, so it goes back, not to a new check", async () => {
    const [verifier, engineer] = firstRound(1);
    const recheck: BotCardRun = {
      ref: REF,
      kind: "check",
      review_key: keyOf(REREVIEW),
      fixes: 1,
      state: "ended",
      started_at: "2026-11-20T09:30:00.000Z",
      ended_at: "2026-11-20T09:35:00.000Z",
    };
    const bots = [{ ...verifier, card_runs: [recheck] } as BotRow, engineer as BotRow];
    const api = vault([{ ref: REF, source: cardSource(REREVIEW, "FAIL") }]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    render(<CardCheckRunner {...props({ api, botsApi: botsOf(bots), launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    expect(launch.mock.calls[0]?.[0]).toEqual({
      kind: "fix",
      ref: REF,
      reviewKey: keyOf(REREVIEW),
      bot: engineer,
    });
  });

  // R5-6: a Verifier line never belongs to the key, even appended below the top (worker) line, so
  // this is still the same reviewed text the ended check covered.
  it("after FAIL, a Verifier line appended below the top one still sends the fix back, not a new check", async () => {
    const verifier = botRow("Verifier", seatProfileId("verifier"), [
      {
        ref: REF,
        kind: "check",
        review_key: keyOf(LINE),
        fixes: 0,
        state: "ended",
        started_at: "2026-11-20T08:00:00.000Z",
        ended_at: "2026-11-20T08:05:00.000Z",
      },
    ]);
    const handoff = `${LINE}\n- 2026-11-20 · verifier · review · this card · note · none`;
    const api = vault([{ ref: REF, source: cardSource(handoff, "FAIL") }]);
    const launch = vi.fn<Launch>().mockResolvedValue("started");
    render(<CardCheckRunner {...props({ api, botsApi: botsOf([verifier, ENGINEER]), launch })} />);
    await waitFor(() => expect(launch).toHaveBeenCalledTimes(1));
    expect(launch.mock.calls[0]?.[0]).toEqual({
      kind: "fix",
      ref: REF,
      reviewKey: keyOf(LINE),
      bot: ENGINEER,
    });
  });
});
