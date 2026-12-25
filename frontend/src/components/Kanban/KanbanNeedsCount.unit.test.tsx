import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BotCardRun, BotRow } from "../../clients/messaging/botsApi";
import type { DisplayMetadata } from "../../state/noteMetadata";
import type { VaultMetadataBatch, VaultMetadataItem } from "../../state/vaultApi";
import { HANG_GUARD_MS } from "../../testing/hangGuard";
import { withProofKeys } from "./cardChecks";
import type { HealView } from "./cardHeals";
import { KanbanNeedsCount } from "./KanbanNeedsCount";
import { KanbanView } from "./KanbanView";
import { type CardRead, readCard } from "./kanbanBody";

afterEach(cleanup);

const meta = (over: Partial<DisplayMetadata> = {}): DisplayMetadata => ({
  state: "ready",
  frontmatter_state: "ready",
  heading_state: "absent",
  display_title: null,
  title_source: null,
  tags: [],
  type: "card",
  status: "todo",
  ...over,
});
const item = (ref: string, over: Partial<DisplayMetadata> = {}): VaultMetadataItem => ({
  ref,
  state: "ready",
  reason: null,
  read_bytes: 1,
  display_metadata: meta(over),
});
const batchOf = (items: VaultMetadataItem[]): VaultMetadataBatch => ({
  items,
  partial: false,
  partial_reasons: [],
  read_bytes: items.length,
  omitted: 0,
});

const SHA = "a".repeat(64);
const rawNote = (source: string) => ({ note: { source, sha256: SHA } });
const PLAIN_BODY = "---\ntype: card\n---\n";
const HANDED_BODY =
  "---\ntype: card\n---\n## Handoff\n- 2026-12-10 · writer · todo · this card · next part · none\n";

const WS = "w1";
const STATUS: Record<string, string> = {
  "kanban/blocked.md": "blocked",
  "kanban/review.md": "review",
  "kanban/checking.md": "review",
  "kanban/fixing.md": "review",
  "kanban/stopped.md": "working",
  "kanban/plain.md": "todo",
};
// Written in the listing at 2026-11-01T00:00Z; the stopped card's run ended after that, so it
// counts as stopped.
const MODIFIED_S = Date.parse("2026-11-01T00:00:00.000Z") / 1000;

const run = (ref: string, over: Partial<BotCardRun>): BotCardRun => ({
  ref,
  kind: "task",
  review_key: null,
  fixes: 0,
  state: "ended",
  started_at: "2026-11-01T00:00:00.000Z",
  ended_at: "2026-11-01T00:05:00.000Z",
  ...over,
});
const bots: BotRow[] = [
  {
    bot_id: "bot-1",
    profile_id: "p1",
    workspace_id: WS,
    profile: null,
    card_runs: [
      run("kanban/checking.md", { kind: "check", state: "live", ended_at: null }),
      run("kanban/fixing.md", { kind: "fix", state: "live", ended_at: null }),
      run("kanban/stopped.md", {}),
    ],
  } as BotRow,
];
const scheduler = { state: "running", attended: true, paused: false } as const;

/** Needs you here: blocked, review, stopped = 3; the checking and fixing review cards are held. */
function fixtureApi() {
  const entries = vi.fn(async () => ({
    entries: Object.keys(STATUS).map((ref) => ({ ref, modified: MODIFIED_S })),
    partial: false,
    partial_reasons: [],
  }));
  const metadata = vi.fn(async (_id: string, asked: readonly string[]) =>
    batchOf(
      asked.map((ref) => item(ref, { status: STATUS[ref] ?? "todo", tags: ["owner/engineer"] })),
    ),
  );
  const note = vi.fn(async (_id: string, _ref: string) => rawNote(PLAIN_BODY));
  return { entries, metadata, note };
}

describe("KanbanNeedsCount", () => {
  it.each([
    [{ closing: false }, 1],
    [{}, 1],
    [{ closing: true }, 0],
  ])(
    "counts a merged proof card only once the server will not close it (%j)",
    async (over, count) => {
      const ref = "kanban/review.md";
      const source =
        "---\ntype: card\n---\n## Request\nDo it\n## Done when\n- [x] Done\n## Handoff\n- 2026-10-31 · engineer · review · this card · ready · none\n";
      const read = await withProofKeys(readCard(rawNote(source)) as CardRead);
      const api = fixtureApi();
      api.entries.mockResolvedValue({
        entries: [{ ref, modified: MODIFIED_S }],
        partial: false,
        partial_reasons: [],
      });
      api.note.mockResolvedValue(rawNote(source));
      const merged = run(ref, {
        kind: "check",
        review_key: read.reviewKey ?? null,
        verdict: "PROVEN",
        proof_key: read.proofKey ?? "",
        check_context: read.checkContext ?? "",
        head_oid: "a".repeat(40),
        landing: "merged",
        ...over,
      });
      const onCount = vi.fn();
      render(
        <KanbanNeedsCount
          api={api}
          workspaceId={WS}
          bots={[{ ...(bots[0] as BotRow), card_runs: [merged] }]}
          changes={0}
          online
          onCount={onCount}
        />,
      );
      await waitFor(() => expect(api.note).toHaveBeenCalled());
      await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(count));
    },
  );

  it("keeps the badge and Kanban view in agreement when a working card ages by a day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const start = MODIFIED_S * 1000;
      vi.setSystemTime(start);
      const api = fixtureApi();
      api.entries.mockResolvedValue({
        entries: [{ ref: "kanban/stopped.md", modified: MODIFIED_S }],
        partial: false,
        partial_reasons: [],
      });
      const onCount = vi.fn();
      render(
        <KanbanNeedsCount
          api={api}
          workspaceId={WS}
          bots={[]}
          changes={0}
          online
          onCount={onCount}
        />,
      );
      await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(0));
      vi.setSystemTime(start + 86_400_000);
      const view = render(
        <KanbanView
          api={api}
          workspaceId={WS}
          onOpenNote={vi.fn()}
          readiness="unknown"
          onOpenSeat={vi.fn()}
          changes={0}
          online
        />,
      );
      await view.findByText("Stopped moving");
      expect(onCount).toHaveBeenLastCalledWith(
        view.container.querySelectorAll("article.kanban-needs-item").length,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("shares card titles from the existing pass and clears them on unmount", async () => {
    const api = fixtureApi();
    api.metadata.mockImplementation(async (_, refs) =>
      batchOf(refs.map((ref) => item(ref, { display_title: "Repair search" }))),
    );
    const onTitles = vi.fn();
    const view = render(
      <KanbanNeedsCount
        api={api}
        workspaceId={WS}
        bots={bots}
        changes={0}
        online
        onCount={vi.fn()}
        onTitles={onTitles}
      />,
    );
    await waitFor(
      () =>
        expect(onTitles.mock.lastCall?.[0]?.titles.get("kanban/plain.md")).toBe("Repair search"),
      { timeout: HANG_GUARD_MS },
    );
    expect(onTitles.mock.lastCall?.[0]?.workspaceId).toBe(WS);
    expect(api.metadata).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(onTitles).toHaveBeenLastCalledWith(null);
  });
  it("reports the number of Needs you items KanbanView renders for the same data", async () => {
    const api = fixtureApi();
    const onCount = vi.fn();
    const counted = render(
      <KanbanNeedsCount
        api={api}
        workspaceId={WS}
        bots={bots}
        changes={0}
        online
        onCount={onCount}
      />,
    );
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(3));

    const view = render(
      <KanbanView
        api={{ entries: api.entries, metadata: api.metadata }}
        workspaceId={WS}
        onOpenNote={vi.fn()}
        botsApi={{ list: async () => ({ bots, scheduler }) }}
        readiness="unknown"
        onOpenSeat={vi.fn()}
        changes={0}
        online
      />,
    );
    await waitFor(() =>
      expect(view.container.querySelectorAll("article.kanban-needs-item")).toHaveLength(3),
    );
    counted.unmount();
  });

  it("counts a waiting card's chat, and KanbanView lists the same number", async () => {
    const api = fixtureApi();
    const session = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    const waiting: BotRow[] = bots.map((bot) => ({
      ...bot,
      card_runs: [
        ...(bot.card_runs ?? []),
        run("kanban/plain.md", { state: "live", ended_at: null, session_id: session }),
      ],
    }));
    const asking = new Set([session]);
    const onCount = vi.fn();
    const counted = render(
      <KanbanNeedsCount
        api={api}
        workspaceId={WS}
        bots={waiting}
        asking={asking}
        changes={0}
        online
        onCount={onCount}
      />,
    );
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(4));
    const view = render(
      <KanbanView
        api={{ entries: api.entries, metadata: api.metadata }}
        workspaceId={WS}
        onOpenNote={vi.fn()}
        botsApi={{ list: async () => ({ bots: waiting, scheduler }) }}
        readiness="unknown"
        onOpenSeat={vi.fn()}
        asking={asking}
        onOpenChat={vi.fn()}
        changes={0}
        online
      />,
    );
    await waitFor(() =>
      expect(view.container.querySelectorAll("article.kanban-needs-item")).toHaveLength(4),
    );
    counted.unmount();
  });

  it("reads card bodies, so a handed todo card is not counted stopped", async () => {
    const api = fixtureApi();
    api.entries.mockResolvedValue({
      entries: [{ ref: "kanban/stopped.md", modified: MODIFIED_S }],
      partial: false,
      partial_reasons: [],
    });
    api.metadata.mockImplementation(async (_id: string, asked: readonly string[]) =>
      batchOf(asked.map((ref) => item(ref, { status: "todo", tags: ["owner/engineer"] }))),
    );
    const props = { workspaceId: WS, bots, changes: 0, online: true };

    const plain = vi.fn();
    const first = render(<KanbanNeedsCount api={api} {...props} onCount={plain} />);
    await waitFor(() => expect(plain).toHaveBeenLastCalledWith(1));
    expect(api.note).toHaveBeenCalledWith(WS, "kanban/stopped.md", expect.anything());
    first.unmount();

    api.note.mockImplementation(async () => rawNote(HANDED_BODY));
    const handed = vi.fn();
    render(<KanbanNeedsCount api={api} {...props} onCount={handed} />);
    await waitFor(() => expect(handed).toHaveBeenLastCalledWith(0));
  });

  it("reports null before the read is ready, and null again on unmount", async () => {
    const api = fixtureApi();
    const onCount = vi.fn();
    const { unmount } = render(
      <KanbanNeedsCount
        api={api}
        workspaceId={WS}
        bots={bots}
        changes={0}
        online
        onCount={onCount}
      />,
    );
    expect(onCount).not.toHaveBeenCalledWith(3);
    expect(onCount.mock.calls.every(([n]) => n === null)).toBe(true);
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(3));
    unmount();
    expect(onCount).toHaveBeenLastCalledWith(null);
  });

  it("reports a changed count only once per change", async () => {
    const api = fixtureApi();
    const onCount = vi.fn();
    const props = { workspaceId: WS, changes: 0, online: true, onCount };
    const view = render(<KanbanNeedsCount api={api} bots={bots} {...props} />);
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(3));
    view.rerender(<KanbanNeedsCount api={api} bots={[...bots]} {...props} />);
    // A second Bot's row ends the live fix, so that review card is the owner's again.
    const fixed = bots.map((bot) => ({
      ...bot,
      card_runs: (bot.card_runs ?? []).map((r) =>
        r.ref === "kanban/fixing.md" ? { ...r, state: "ended" as const } : r,
      ),
    }));
    view.rerender(<KanbanNeedsCount api={api} bots={fixed} {...props} />);
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(4));
    expect(onCount.mock.calls.filter(([n]) => n === 3)).toHaveLength(1);
  });

  it("does not restart its read on a rerender with new but equal props", async () => {
    const api = fixtureApi();
    const onCount = vi.fn();
    const make = () => (
      <KanbanNeedsCount
        api={{ ...api }}
        workspaceId={WS}
        bots={[...bots]}
        changes={0}
        online
        onCount={(n) => onCount(n)}
      />
    );
    const view = render(make());
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(3));
    expect(api.entries).toHaveBeenCalledTimes(1);
    view.rerender(make());
    view.rerender(make());
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(3));
    expect(api.entries).toHaveBeenCalledTimes(1);
  });

  it("leaves a card in the heal view's away out and counts it again once it leaves away", async () => {
    const api = fixtureApi();
    const onCount = vi.fn();
    const healOf = (away: string[]): HealView => ({
      workspaceId: WS,
      stopped: new Set(["kanban/stopped.md"]),
      away: new Set(away),
      chips: new Map(),
    });
    const props = { api, workspaceId: WS, bots, changes: 0, online: true, onCount };
    const view = render(<KanbanNeedsCount {...props} heal={healOf(["kanban/stopped.md"])} />);
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(2), { timeout: HANG_GUARD_MS });
    view.rerender(<KanbanNeedsCount {...props} heal={healOf([])} />);
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(3), { timeout: HANG_GUARD_MS });
  });

  it("reads again for a changed frame", async () => {
    const api = fixtureApi();
    const onCount = vi.fn();
    const props = { api, workspaceId: WS, bots, online: true, onCount };
    const view = render(<KanbanNeedsCount {...props} changes={0} />);
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(3));
    view.rerender(<KanbanNeedsCount {...props} changes={1} />);
    await waitFor(() => expect(api.entries).toHaveBeenCalledTimes(2));
  });
});
