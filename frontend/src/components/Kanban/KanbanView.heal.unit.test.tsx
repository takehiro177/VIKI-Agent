import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BotCardRun, BotRow } from "../../clients/messaging/botsApi";
import { t, tf } from "../../i18n/t";
import type { DisplayMetadata } from "../../state/noteMetadata";
import type { VaultMetadataBatch, VaultMetadataItem } from "../../state/vaultApi";
import { HANG_GUARD_MS } from "../../testing/hangGuard";
import { TEAM } from "../Bots/team";
import type { HealChip, HealView } from "./cardHeals";
import { KanbanView, type KanbanViewProps } from "./KanbanView";
import { cardLineWords } from "./kanbanMessage";
import type { WakeResult } from "./useCardAnswer";

afterEach(cleanup);

const wait = { timeout: HANG_GUARD_MS };
const WS = "w1";
const REF = "kanban/stopped.md";
const MODIFIED_S = Date.UTC(2026, 10, 10, 0, 0) / 1000;
const NOW = Date.UTC(2026, 10, 10, 1, 0);
const scheduler = { state: "running", attended: true, paused: false } as const;
const SHA = "a".repeat(64);
const PLAIN = "---\ntype: card\n---\n";
const HANDED =
  "---\ntype: card\n---\n## Handoff\n- 2026-12-10 · writer · todo · this card · next part · none\n";

const seatProfileId = (seat: string) => TEAM.find((s) => s.seat === seat)?.profileId ?? "";
const botNamed = (name: string, seat: string, runs: BotCardRun[]): BotRow =>
  ({
    bot_id: `bot-${name}`,
    profile_id: seatProfileId(seat),
    workspace_id: WS,
    profile: {
      revision: 1,
      archived: false,
      identity: { name, purpose: "", avatar_asset_id: null, accent: "blue", shape: "circle" },
    },
    card_runs: runs,
  }) as BotRow;
const run = (over: Partial<BotCardRun>): BotCardRun => ({
  ref: REF,
  kind: "task",
  review_key: null,
  fixes: 0,
  state: "ended",
  started_at: "2026-11-09T23:00:00.000Z",
  ended_at: "2026-11-10T00:05:00.000Z",
  ...over,
});

const worker = botNamed("Engineer", "engineer", [run({})]);
// Ops ran on the card after the worker stopped: its ended run is the card's newest run.
const ops = botNamed("Ops", "ops", [
  run({ started_at: "2026-11-10T00:10:00.000Z", ended_at: "2026-11-10T00:20:00.000Z" }),
]);

const meta = (status: string): DisplayMetadata => ({
  state: "ready",
  frontmatter_state: "ready",
  heading_state: "absent",
  display_title: null,
  title_source: null,
  tags: ["owner/engineer"],
  type: "card",
  status,
});
const batchOf = (refs: readonly string[], status: string): VaultMetadataBatch => ({
  items: refs.map(
    (ref): VaultMetadataItem => ({
      ref,
      state: "ready",
      reason: null,
      read_bytes: 1,
      display_metadata: meta(status),
    }),
  ),
  partial: false,
  partial_reasons: [],
  read_bytes: refs.length,
  omitted: 0,
});

function mount(
  heal: HealView | null | undefined,
  over: { status?: string; body?: string; bots?: BotRow[] } & Partial<KanbanViewProps> = {},
) {
  const { status = "working", body = PLAIN, bots = [worker, ops], ...rest } = over;
  const props: KanbanViewProps = {
    api: {
      entries: async () => ({
        entries: [{ ref: REF, modified: MODIFIED_S }],
        partial: false,
        partial_reasons: [],
      }),
      metadata: async (_id, asked) => batchOf(asked, status),
      note: async () => ({ note: { source: body, sha256: SHA } }),
    },
    workspaceId: WS,
    onOpenNote: vi.fn(),
    botsApi: { list: async () => ({ bots, scheduler }) },
    readiness: "unknown",
    onOpenSeat: vi.fn(),
    changes: 0,
    online: true,
    nowMs: NOW,
    ...(heal === undefined ? {} : { heal }),
    ...rest,
  };
  return { props, ...render(<KanbanView {...props} />) };
}

const healOf = (over: Partial<HealView> = {}): HealView => ({
  workspaceId: WS,
  stopped: new Set([REF]),
  away: new Set(),
  chips: new Map(),
  ...over,
});
const chipOf = (chip: HealChip) => new Map([[REF, chip]]);
const needsItems = (container: HTMLElement) =>
  container.querySelectorAll("article.kanban-needs-item");
const stoppedWords = (bot: string) => tf("kanban.card.run_stopped", { bot });

describe("KanbanView heal view", () => {
  it("a healing card leaves Needs you, and comes back once it leaves away", async () => {
    const { container, rerender, props } = mount(healOf({ away: new Set([REF]) }));
    await screen.findByText(REF, undefined, wait);
    expect(needsItems(container)).toHaveLength(0);
    rerender(<KanbanView {...props} heal={healOf()} />);
    await waitFor(() => expect(needsItems(container)).toHaveLength(1), wait);
  });

  it("without a heal view keeps today's rule: the stopped card is in Needs you", async () => {
    const { container } = mount(undefined);
    await waitFor(() => expect(needsItems(container)).toHaveLength(1), wait);
  });

  it("ignores a heal view of another workspace", async () => {
    const { container } = mount(healOf({ workspaceId: "w2", away: new Set([REF]) }));
    await waitFor(() => expect(needsItems(container)).toHaveLength(1), wait);
  });

  it("shows the chip in place of the run note", async () => {
    const { container } = mount(healOf({ away: new Set([REF]), chips: chipOf("retry_soon") }));
    await screen.findByText(t("kanban.heal.retry_soon"), undefined, wait);
    expect(container.querySelector(".kanban-card-note")?.textContent).toBe(
      t("kanban.heal.retry_soon"),
    );
    expect(screen.queryByText(stoppedWords("Ops"))).toBeNull();
    expect(screen.queryByText(stoppedWords("Engineer"))).toBeNull();
  });

  it.each(["ops_live", "ops_failed"] as const)("shows the %s chip", async (chip) => {
    mount(healOf({ chips: chipOf(chip) }));
    await screen.findByText(t(`kanban.heal.${chip}`), undefined, wait);
  });

  it("hides 'Started by itself' under a chip and keeps it without one", async () => {
    const started = botNamed("Engineer", "engineer", [run({ auto: true })]);
    const first = mount(healOf({ chips: chipOf("ops_failed") }), { bots: [started] });
    await screen.findByText(t("kanban.heal.ops_failed"), undefined, wait);
    expect(screen.queryByText(t("kanban.card.started_itself"))).toBeNull();
    first.unmount();
    mount(healOf(), { bots: [started] });
    await screen.findByText(t("kanban.card.started_itself"), undefined, wait);
  });

  it("hides the dry run's start words under a chip and shows them without one", async () => {
    const idle = botNamed("Engineer", "engineer", []);
    const start = {
      status: "todo",
      bots: [idle],
      onStartCard: vi.fn(),
      onCheckStarts: async (cards: unknown[]) => cards.map(() => "model_unlisted"),
    };
    const words = cardLineWords({ code: "model_unlisted" });
    const first = mount(healOf(), start);
    await screen.findByText(words, undefined, wait);
    first.unmount();
    mount(healOf({ chips: chipOf("retry_soon") }), start);
    await screen.findByText(t("kanban.heal.retry_soon"), undefined, wait);
    await screen.findByRole("button", { name: "Start" }, wait);
    expect(screen.queryByText(words)).toBeNull();
  });

  it.each([
    ["ops_live", { state: "live" as const, ended_at: null }],
    ["ops_failed", {}],
  ] as const)("keeps Open chat on a %s tile and opens the Ops run's chat", async (chip, over) => {
    const session = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    const opsRun = botNamed("Ops", "ops", [
      run({ started_at: "2026-11-10T00:10:00.000Z", session_id: session, ...over }),
    ]);
    const onOpenChat = vi.fn();
    mount(healOf({ chips: chipOf(chip) }), { bots: [worker, opsRun], onOpenChat });
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: tf("kanban.card.open_chat_label", { bot: "Ops" }) },
        wait,
      ),
    );
    expect(onOpenChat).toHaveBeenCalledWith(session);
  });

  it("names the worker, not an ended Ops run, on a stopped card", async () => {
    mount(healOf());
    const label = await screen.findAllByText(stoppedWords("Engineer"), undefined, wait);
    expect(label.length).toBeGreaterThan(0);
    expect(screen.queryByText(stoppedWords("Ops"))).toBeNull();
  });

  it("shows a handed todo card the heal view calls stopped as stopped, not handed", async () => {
    const { container } = mount(healOf(), { status: "todo", body: HANDED });
    await waitFor(() => expect(needsItems(container)).toHaveLength(1), wait);
    expect(container.querySelector(".kanban-card .kanban-stale")?.textContent).toBe(
      stoppedWords("Engineer"),
    );
  });

  it("uses the original worker for Resume when Ops was the last delivery", async () => {
    const onResume = vi.fn<NonNullable<KanbanViewProps["onResume"]>>().mockResolvedValue("thread");
    const original = { ...worker, kanban_runs: [], kanban_workers: [run({ auto_kind: "retry" })] };
    const latest = { ...ops, kanban_runs: [run({ auto_kind: "ops" })] };
    mount(healOf(), {
      onResume,
      botsApi: { list: async () => ({ bots: [original, latest], scheduler, card_runner: true }) },
    });
    fireEvent.click(await screen.findByRole("button", { name: /Resume/ }, wait));
    await waitFor(() => expect(onResume).toHaveBeenCalledWith(original, REF, true), wait);
  });

  it("resumes through the worker run's Bot", async () => {
    const onResume = vi
      .fn<(bot: BotRow, ref: string, plain: boolean) => Promise<WakeResult>>()
      .mockResolvedValue("thread");
    mount(healOf(), { onResume });
    fireEvent.click(await screen.findByRole("button", { name: /Resume/ }, wait));
    await waitFor(() => expect(onResume).toHaveBeenCalledTimes(1), wait);
    expect(onResume).toHaveBeenCalledWith(worker, REF, true);
  });
});
