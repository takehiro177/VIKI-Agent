// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present
// under Vitest, which runs tests through Node, not a bundled browser.
import { createHash } from "node:crypto";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccountApi, PlanLimitReading } from "../../clients/app/accountApi";
import { CardLineApiError } from "../../clients/code/cardLineApi";
import type { PullJson, PullProjectRowJson } from "../../clients/code/pullsApi";
import type { BotLearningApi, LearningProposal } from "../../clients/messaging/botLearningApi";
import type {
  BotCardRun,
  BotDeliveryReceipt,
  BotRow,
  BotsApi,
} from "../../clients/messaging/botsApi";
import { t, tf } from "../../i18n/t";
import type { DisplayMetadata } from "../../state/noteMetadata";
import type {
  HealthRead,
  ProjectGroup,
  ProjectRow,
  ProjectsTimers,
  PullRead,
} from "../../state/projects";
import { PULL_OPEN_MS } from "../../state/pullRefresh";
import type {
  VaultApi,
  VaultMetadataBatch,
  VaultMetadataItem,
  VaultSaveOutcome,
} from "../../state/vaultApi";
import { HANG_GUARD_MS } from "../../testing/hangGuard";
import type { BotStatus } from "../Bots/botStatus";
import { TEAM } from "../Bots/team";
import { withProofKeys } from "../Kanban/cardChecks";
import type { HealView } from "../Kanban/cardHeals";
import { KanbanView } from "../Kanban/KanbanView";
import { type CardRead, readCard } from "../Kanban/kanbanBody";
import { wakeMessage, wakeThreadMessage } from "../Kanban/kanbanMessage";
import type { KanbanWrite, WakeResult } from "../Kanban/useCardAnswer";
import { BotHome, type BotHomeProps, type BotHomeWork } from "./BotHome";

afterEach(() => {
  cleanup();
});

type Api = Pick<VaultApi, "entries" | "metadata"> & Partial<Pick<VaultApi, "note">>;
type Bots = Pick<BotsApi, "list">;
const scheduler = { state: "running", attended: true, paused: false } as const;
const botsOf = (bots: BotRow[]): Bots => ({ list: async () => ({ bots, scheduler }) });
const seatProfileId = (seat: string) => TEAM.find((s) => s.seat === seat)?.profileId ?? "";
const botNamed = (name: string, seat: string, extra: Partial<BotRow> = {}): BotRow =>
  ({
    bot_id: `bot-${name}`,
    profile_id: seatProfileId(seat),
    workspace_id: "w1",
    profile: {
      revision: 1,
      archived: false,
      identity: { name, purpose: "", avatar_asset_id: null, accent: "blue", shape: "circle" },
    },
    ...extra,
  }) as BotRow;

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
const listingOf = (refs: string[]) => ({
  entries: refs.map((ref) => ({ ref })),
  partial: false,
  partial_reasons: [],
});

const SHA = "a".repeat(64);
const cardSource = (status: string) =>
  "---\n" +
  `type: card\nstatus: ${status}\nmodified: 2026-11-01\n` +
  "---\n\n" +
  "## Summary\n" +
  `Now: ${status} now\n\n` +
  "## Needs you\n" +
  "Ship it?\n" +
  "- A. Ship (recommended): go live\n\n" +
  "## Done when\n" +
  "- [x] a\n- [ ] b\n";
const rawNote = (source: string) => ({ note: { source, sha256: SHA } });
const writeOf = (saveNote: VaultApi["saveNote"]): KanbanWrite => ({
  api: { saveNote, note: async () => rawNote("") },
  workspaceId: "w1",
  policyRevision: 1,
  rootPhysicalId: "root-1",
});
const saved = (): VaultSaveOutcome => ({
  operation_id: "op-1",
  status: "saved",
  cleanup_pending: false,
});

interface Card {
  status: string;
  tags?: string[];
  title?: string;
}
function cardsApi(cards: Record<string, Card>): Api {
  return {
    entries: async () => listingOf(Object.keys(cards)),
    metadata: async (_id, asked) =>
      batchOf(
        asked.map((ref) =>
          item(ref, {
            status: cards[ref]?.status ?? "todo",
            tags: cards[ref]?.tags ?? [],
            display_title: cards[ref]?.title ?? null,
          }),
        ),
      ),
    note: async (_id, ref) => rawNote(cardSource(cards[ref]?.status ?? "todo")),
  };
}

const NOW = new Date(2026, 10, 9, 12).getTime();
const SESSION = "11111111-2222-4333-8444-555555555555";
const IDLE: BotStatus = { state: "idle", text: "Idle" };
const engineer = botNamed("Engineer", "engineer");
const runOf = (over: Partial<BotCardRun> & { ref: string }): BotCardRun => ({
  kind: "task",
  review_key: null,
  fixes: 0,
  state: "live",
  started_at: "2026-11-09T01:00:00.000Z",
  ended_at: null,
  ...over,
});

function homeProps(api: Api | undefined, over: Partial<BotHomeProps> = {}): BotHomeProps {
  return {
    bot: engineer,
    role: "Builds the thing",
    status: IDLE,
    ...(api === undefined ? {} : { api }),
    botsApi: botsOf([engineer]),
    workspaceId: "w1",
    changes: 0,
    online: true,
    write: null,
    usage: false,
    folds: new Map(),
    onFold: vi.fn(),
    onShowBot: vi.fn(),
    onOpenChat: vi.fn(),
    onOpenNote: vi.fn(),
    onOpenKanban: vi.fn(),
    onOpenSession: vi.fn(),
    nowMs: NOW,
    ...over,
  };
}
function setup(api: Api | undefined, over: Partial<BotHomeProps> = {}) {
  const props = homeProps(api, over);
  return { props, ...render(<BotHome {...props} />) };
}
const region = () => screen.getByRole("region", { name: "Bot activity" });
const regionNamed = (name: string) => within(region()).getByRole("button", { name });

const OWN = ["owner/engineer"];

describe("BotHome cards", () => {
  it("draws the header, this Bot's groups and Automations, and no card of another seat", async () => {
    const api = cardsApi({
      "kanban/b.md": { status: "blocked", tags: OWN, title: "Fix login" },
      "kanban/w.md": { status: "working", tags: OWN, title: "Build form" },
      "kanban/t.md": { status: "todo", tags: OWN, title: "Plan release" },
      "kanban/d.md": { status: "done", tags: OWN, title: "Ship docs" },
      "kanban/x.md": { status: "blocked", tags: ["owner/research"], title: "Foreign card" },
    });
    setup(api, {
      folds: new Map([
        ["home:planned", true],
        ["home:closed", true],
      ]),
      routines: <p>Routine slot</p>,
    });
    expect(await screen.findByText("Fix login")).toBeTruthy();
    const home = within(region());
    expect(home.getByText("Engineer")).toBeTruthy();
    expect(home.getByText("Builds the thing")).toBeTruthy();
    for (const title of ["Needs you", "In progress", "Planned", "Closed"]) {
      expect(home.getByRole("button", { name: new RegExp(`^${title}`) })).toBeTruthy();
    }
    for (const title of ["Build form", "Plan release", "Ship docs"]) {
      expect(home.getByText(title)).toBeTruthy();
    }
    expect(home.queryByText("Foreign card")).toBeNull();
    expect(home.getByText("Routine slot")).toBeTruthy();
  });

  it("opens the newest run's chat from In progress, and only for a real session id", async () => {
    const withRuns = botNamed("Engineer", "engineer", {
      card_runs: [
        runOf({ ref: "kanban/w.md", session_id: SESSION }),
        runOf({ ref: "kanban/v.md", session_id: "b1" }),
      ],
    });
    const api = cardsApi({
      "kanban/w.md": { status: "working", tags: OWN, title: "Build form" },
      "kanban/v.md": { status: "working", tags: OWN, title: "Tab id card" },
    });
    const { props } = setup(api, { botsApi: botsOf([withRuns]), bot: withRuns });
    await screen.findByText("Build form");
    const buttons = within(region()).getAllByRole("button", { name: t("kanban.card.open_chat") });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0] as HTMLElement);
    expect(props.onOpenChat).toHaveBeenCalledWith(SESSION);
    expect(props.onOpenChat).toHaveBeenCalledTimes(1);
  });

  it("opens a card from its title", async () => {
    const api = cardsApi({ "kanban/w.md": { status: "working", tags: OWN, title: "Build form" } });
    const { props } = setup(api);
    fireEvent.click(await screen.findByRole("button", { name: "Build form" }));
    expect(props.onOpenNote).toHaveBeenCalledWith("kanban/w.md");
  });

  it("reads again when refreshKey changes after the first render, not before", async () => {
    const api = cardsApi({ "kanban/w.md": { status: "working", tags: OWN, title: "Build form" } });
    const entries = vi.fn(api.entries);
    const counted = { ...api, entries };
    const { props, rerender } = setup(counted, { refreshKey: "a" });
    await screen.findByText("Build form");
    expect(entries).toHaveBeenCalledTimes(1);
    rerender(<BotHome {...props} api={counted} refreshKey="a" />);
    expect(entries).toHaveBeenCalledTimes(1);
    rerender(<BotHome {...props} api={counted} refreshKey="b" />);
    await waitFor(() => expect(entries.mock.calls.length).toBeGreaterThan(1));
  });
});

describe("BotHome states", () => {
  it("says so, with a way to Kanban, when the Bot has no cards", async () => {
    const api = cardsApi({ "kanban/x.md": { status: "todo", tags: ["owner/research"] } });
    const { props } = setup(api);
    expect(await screen.findByText(t("bots.home.noCards"))).toBeTruthy();
    fireEvent.click(regionNamed(t("bots.home.openKanban")));
    expect(props.onOpenKanban).toHaveBeenCalledTimes(1);
  });

  it("shows the loading line until the read is ready", async () => {
    const api: Api = { entries: () => new Promise(() => {}), metadata: async () => batchOf([]) };
    setup(api);
    expect(await screen.findByText(t("kanban.loading"))).toBeTruthy();
    expect(screen.queryByText(t("bots.home.noCards"))).toBeNull();
  });

  it("shows the error line when the first read fails", async () => {
    const api: Api = {
      entries: async () => {
        throw new Error("down");
      },
      metadata: async () => batchOf([]),
    };
    setup(api);
    expect((await screen.findByRole("alert")).textContent).toBe(t("kanban.error"));
  });

  it("without write scope shows the cards read-only, the line to Kanban and Open Kanban", async () => {
    const api = cardsApi({ "kanban/b.md": { status: "blocked", tags: OWN, title: "Fix login" } });
    const { props } = setup(api, { write: null });
    expect(await screen.findByText(t("bots.home.answerInKanban"))).toBeTruthy();
    expect(screen.getByText("Ship it?")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /A · Ship/ })).toBeNull();
    expect(screen.queryByRole("button", { name: t("kanban.needs.reply_open") })).toBeNull();
    fireEvent.click(regionNamed(t("bots.home.openKanban")));
    expect(props.onOpenKanban).toHaveBeenCalledTimes(1);
  });

  it("with write scope draws the answer controls and not the line to Kanban", async () => {
    const api = cardsApi({ "kanban/b.md": { status: "blocked", tags: OWN, title: "Fix login" } });
    setup(api, { write: writeOf(vi.fn<VaultApi["saveNote"]>()) });
    expect(await screen.findByRole("button", { name: /A · Ship/ })).toBeTruthy();
    expect(screen.queryByText(t("bots.home.answerInKanban"))).toBeNull();
  });
});

describe("BotHome outside the active vault", () => {
  const receipt = {
    attempt_id: "att-1",
    routine_id: "r-1",
    session_id: SESSION,
    outcome: "succeeded",
    attention: "silent",
    reason: "show_all",
    state: "sent",
    delivery_reason: "none",
    created_at: "2026-11-09T00:00:00.000Z",
    updated_at: "2026-11-09T00:00:00.000Z",
  } as BotDeliveryReceipt;

  it("without an api draws the header and the receipt and reads nothing", () => {
    const bot = botNamed("Engineer", "engineer", { latest_delivery: receipt });
    const { props } = setup(undefined, { bot });
    expect(within(region()).getByText("Engineer")).toBeTruthy();
    expect(screen.getByText("Routine outcome: Succeeded")).toBeTruthy();
    fireEvent.click(regionNamed("Open latest run chat"));
    expect(props.onOpenSession).toHaveBeenCalledWith(SESSION);
    expect(screen.queryByText(t("bots.home.noCards"))).toBeNull();
    expect(screen.queryByText(t("kanban.loading"))).toBeNull();
  });

  it("with an api but a Bot of another workspace draws the same and never reads", async () => {
    const away = botNamed("Engineer", "engineer", {
      workspace_id: "w2",
      latest_delivery: receipt,
    });
    const api = cardsApi({ "kanban/w.md": { status: "working", tags: OWN } });
    const entries = vi.fn(api.entries);
    const list = vi.fn(botsOf([away]).list);
    setup({ ...api, entries }, { bot: away, botsApi: { list } });
    expect(screen.getByText("Routine outcome: Succeeded")).toBeTruthy();
    expect(within(region()).getByText("Engineer")).toBeTruthy();
    await act(async () => {});
    expect(screen.queryByText(t("bots.home.noCards"))).toBeNull();
    expect(screen.queryByText(t("kanban.loading"))).toBeNull();
    expect(entries).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });
});

describe("BotHome Automations", () => {
  const receipt = (over: Partial<BotDeliveryReceipt> = {}): BotDeliveryReceipt =>
    ({
      attempt_id: "att-1",
      routine_id: "r-1",
      session_id: SESSION,
      outcome: "succeeded",
      attention: "silent",
      reason: "show_all",
      state: "sent",
      delivery_reason: "none",
      created_at: "2026-11-09T00:00:00.000Z",
      updated_at: "2026-11-09T00:00:00.000Z",
      ...over,
    }) as BotDeliveryReceipt;
  const withReceipt = (over: Partial<BotDeliveryReceipt> = {}) =>
    botNamed("Engineer", "engineer", { latest_delivery: receipt(over) });
  const quiet = cardsApi({ "kanban/w.md": { status: "working", tags: OWN, title: "Build form" } });

  it("shows the latest run's outcome, delivery and a way to its chat under an Automations heading", async () => {
    const { props } = setup(quiet, { botsApi: botsOf([withReceipt()]) });
    expect(await screen.findByText("Routine outcome: Succeeded")).toBeTruthy();
    expect(screen.getByText("Mattermost delivery: Sent")).toBeTruthy();
    expect(within(region()).getByText(t("bots.activity.routines"))).toBeTruthy();
    fireEvent.click(regionNamed("Open latest run chat"));
    expect(props.onOpenSession).toHaveBeenCalledWith(SESSION);
  });

  it("hides the delivery line when delivery is off", async () => {
    setup(quiet, { botsApi: botsOf([withReceipt({ state: "off" })]) });
    expect(await screen.findByText("Routine outcome: Succeeded")).toBeTruthy();
    expect(screen.queryByText(/Mattermost delivery/)).toBeNull();
  });

  it("leaves the heading to the routines slot when there is one", async () => {
    setup(quiet, {
      botsApi: botsOf([withReceipt()]),
      routines: <h3>Slot heading</h3>,
    });
    expect(await screen.findByText("Routine outcome: Succeeded")).toBeTruthy();
    expect(within(region()).queryByText(t("bots.activity.routines"))).toBeNull();
    expect(within(region()).getByText("Slot heading")).toBeTruthy();
  });

  it("draws nothing for Automations without a receipt or a slot", async () => {
    setup(quiet);
    await screen.findByText("Build form");
    expect(within(region()).queryByText(t("bots.activity.routines"))).toBeNull();
    expect(screen.queryByText(/Routine outcome/)).toBeNull();
  });
});

describe("BotHome answers match Kanban", () => {
  async function answered(host: "home" | "kanban", kind: "decide" | "approve") {
    const status = kind === "decide" ? "blocked" : "review";
    const saveNote = vi.fn<VaultApi["saveNote"]>().mockResolvedValue(saved());
    const onWake = vi
      .fn<
        (bot: BotRow, text: string, threadText: string | null, ref: string) => Promise<WakeResult>
      >()
      .mockResolvedValue("sent");
    const api = cardsApi({ "kanban/c.md": { status, tags: OWN } });
    const write = writeOf(saveNote);
    const view =
      host === "home"
        ? render(<BotHome {...homeProps(api, { write, onWake })} />)
        : render(
            <KanbanView
              api={api}
              workspaceId="w1"
              onOpenNote={vi.fn()}
              botsApi={botsOf([engineer])}
              readiness="unknown"
              onOpenSeat={vi.fn()}
              changes={0}
              online={true}
              write={write}
              onWake={onWake}
              nowMs={NOW}
            />,
          );
    if (host === "kanban")
      await waitFor(() => expect(screen.getAllByText("Engineer").length).toBeGreaterThan(0));
    fireEvent.click(
      await screen.findByRole("button", {
        name: kind === "decide" ? /A · Ship/ : t("kanban.needs.approve"),
      }),
    );
    await waitFor(() => expect(saveNote).toHaveBeenCalledTimes(1));
    // The undo window is open once its notice is up; unmounting closes it and wakes the Bot.
    await screen.findByRole("button", { name: t("kanban.notice.undo") });
    view.unmount();
    if (kind === "decide") await waitFor(() => expect(onWake).toHaveBeenCalledTimes(1));
    await act(async () => {});
    return { saves: saveNote.mock.calls, wakes: onWake.mock.calls };
  }

  it.each(["decide", "approve"] as const)(
    "gives the same saved text and wake for %s in Home and in Kanban",
    async (kind) => {
      const inKanban = await answered("kanban", kind);
      cleanup();
      const inHome = await answered("home", kind);
      expect(inKanban.saves).toHaveLength(1);
      expect(inHome.saves).toEqual(inKanban.saves);
      expect(inHome.wakes).toEqual(inKanban.wakes);
      if (kind === "decide") {
        expect(inHome.wakes[0]).toEqual([
          engineer,
          wakeMessage(false),
          wakeThreadMessage("kanban/c.md", false),
          "kanban/c.md",
        ]);
      }
    },
  );

  it.each([true, false])(
    "routes an answer through the card claim with automatic work %s",
    async (autoVault) => {
      const saveNote = vi.fn<VaultApi["saveNote"]>().mockResolvedValue(saved());
      const onWake = vi.fn<NonNullable<BotHomeProps["onWake"]>>().mockResolvedValue("sent");
      const onStartCard = vi.fn<NonNullable<BotHomeProps["onStartCard"]>>().mockResolvedValue();
      const { unmount } = setup(cardsApi({ "kanban/c.md": { status: "blocked", tags: OWN } }), {
        write: writeOf(saveNote),
        onWake,
        onStartCard,
        autoVault,
        botsApi: { list: async () => ({ bots: [engineer], scheduler, card_runner: true }) },
      });
      fireEvent.click(await screen.findByRole("button", { name: /A · Ship/ }));
      await screen.findByRole("button", { name: t("kanban.notice.undo") });
      unmount();
      expect(onWake).not.toHaveBeenCalled();
      if (autoVault) expect(onStartCard).not.toHaveBeenCalled();
      else
        expect(onStartCard).toHaveBeenCalledWith(
          expect.objectContaining({ ref: "kanban/c.md", status: "todo" }),
          engineer.bot_id,
          true, // an answer wakes the card, it never grants the first Start
        );
    },
  );

  it("lets the owner close a proof card when no Verifier is seated", async () => {
    const ref = "kanban/c.md";
    const onOpenSeat = vi.fn();
    const run = runOf({
      ref,
      proof_key: "b".repeat(64),
      state: "ended",
      ended_at: "2026-12-01T00:00:00Z",
    });
    setup(cardsApi({ [ref]: { status: "review", tags: OWN } }), {
      write: writeOf(vi.fn<VaultApi["saveNote"]>()),
      onOpenSeat,
      botsApi: {
        list: async () => ({
          bots: [{ ...engineer, kanban_runs: [run] }],
          scheduler,
          card_runner: true,
        }),
      },
    });
    expect(await screen.findByText(t("kanban.needs.no_verifier"))).toBeTruthy();
    expect(screen.getByRole("button", { name: t("kanban.needs.approve") })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t("kanban.start.open_bots") }));
    expect(onOpenSeat).toHaveBeenCalledWith("verifier");
  });

  it("offers Approve on a proven card once its pull request is the owner's to merge", async () => {
    const ref = "kanban/c.md";
    const source =
      "---\ntype: card\nstatus: review\n---\n\n## Request\nShip it.\n\n## Done when\n- [x] a\n\n" +
      "## Check\nVerdict: PROVEN\n\n" +
      "## Handoff\n- 2026-10-31 · engineer · review · this card · check · none\n";
    const read = await withProofKeys(readCard(rawNote(source)) as CardRead);
    const check = runOf({
      ref,
      run_id: "00000000-0000-4000-8000-0000000000f1",
      kind: "check",
      review_key: read.reviewKey ?? null,
      state: "ended",
      started_at: "2026-10-31T01:00:00.000Z",
      ended_at: "2026-10-31T01:05:00.000Z",
      verdict: "PROVEN",
      proof_key: read.proofKey ?? "",
      check_context: read.checkContext ?? "",
      head_oid: "c".repeat(40),
      landing: "auto_off",
      landing_at: new Date(NOW - 60_000).toISOString(),
    });
    const verifier = botNamed("Verifier", "verifier", { kanban_runs: [check] });
    const view = setup(
      {
        ...cardsApi({ [ref]: { status: "review", tags: OWN } }),
        note: async () => rawNote(source),
      },
      {
        write: writeOf(vi.fn<VaultApi["saveNote"]>()),
        botsApi: botsOf([{ ...engineer, kanban_runs: [] }, verifier]),
        cardCopy: () => ({ openPr: true, lands: false }),
      },
    );
    const approve = { name: t("kanban.needs.approve") };
    expect(await screen.findByRole("button", approve)).toBeTruthy();
    expect(screen.getByText(/Merge it on GitHub, then choose Approve\./)).toBeTruthy();
    view.rerender(<BotHome {...view.props} cardCopy={() => ({ openPr: false })} />);
    await waitFor(() => expect(screen.queryByRole("button", approve)).toBeNull());
  });

  it("tells how to release a review card the server holds for the owner's Start", async () => {
    const ref = "kanban/c.md";
    setup(cardsApi({ [ref]: { status: "review", tags: OWN } }), {
      botsApi: {
        list: async () => ({
          bots: [engineer],
          scheduler,
          card_runner: true,
          kanban_waiting: [{ workspace_id: engineer.workspace_id, ref }],
        }),
      },
    });
    expect(await screen.findByText(t("kanban.needs.review_unapproved"))).toBeTruthy();
  });

  it("shows a card waiting for its first Start in Needs you and starts it", async () => {
    const ref = "kanban/c.md";
    const onStartCard = vi
      .fn<NonNullable<BotHomeProps["onStartCard"]>>()
      .mockRejectedValueOnce(new CardLineApiError("card_held"))
      .mockResolvedValue();
    setup(cardsApi({ [ref]: { status: "todo", tags: OWN } }), {
      onStartCard,
      awaitingStart: new Set([ref]),
      botsApi: { list: async () => ({ bots: [engineer], scheduler, card_runner: true }) },
    });
    const start = await screen.findByRole("button", { name: t("kanban.card.start") });
    expect(screen.getByText(t("kanban.refusal.auto_unapproved"))).toBeTruthy();
    await waitFor(() => expect((start as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(start);
    expect((await screen.findByRole("alert")).textContent).toBe(t("kanban.refusal.card_held"));
    expect(onStartCard).toHaveBeenCalledWith(expect.objectContaining({ ref }), engineer.bot_id);
  });

  it.each(["pending", "failed", "proof", "manual"])(
    "offers Approve only on a known manual review (%s)",
    async (mode) => {
      const saveNote = vi.fn<VaultApi["saveNote"]>().mockResolvedValue(saved());
      const ref = "kanban/c.md";
      const list: Bots["list"] = async () => {
        if (mode === "pending") return new Promise<never>(() => {});
        if (mode === "failed") throw new Error("unavailable");
        const run = runOf({ ref, proof_key: "b".repeat(64) });
        return {
          bots: [{ ...engineer, kanban_runs: mode === "proof" ? [run] : [] }],
          scheduler,
          card_runner: true,
        };
      };
      setup(cardsApi({ [ref]: { status: "review", tags: OWN } }), {
        write: writeOf(saveNote),
        botsApi: { list },
      });
      const approve = { name: t("kanban.needs.approve") };
      if (mode === "manual") {
        fireEvent.click(await screen.findByRole("button", approve));
        await waitFor(() => expect(saveNote).toHaveBeenCalledTimes(1));
      } else {
        await screen.findByRole("button", { name: /Send back/ });
        expect(screen.queryByRole("button", approve)).toBeNull();
        expect(saveNote).not.toHaveBeenCalled();
      }
    },
  );

  it("wakes the Bot with the seated text when a Bot holds the Verifier seat", async () => {
    const saveNote = vi.fn<VaultApi["saveNote"]>().mockResolvedValue(saved());
    const onWake = vi
      .fn<
        (bot: BotRow, text: string, threadText: string | null, ref: string) => Promise<WakeResult>
      >()
      .mockResolvedValue("sent");
    const verifier = botNamed("Verifier", "verifier");
    const api = cardsApi({ "kanban/c.md": { status: "blocked", tags: OWN } });
    const view = render(
      <BotHome
        {...homeProps(api, {
          write: writeOf(saveNote),
          onWake,
          botsApi: botsOf([engineer, verifier]),
        })}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: /A · Ship/ }));
    await waitFor(() => expect(saveNote).toHaveBeenCalledTimes(1));
    await screen.findByRole("button", { name: t("kanban.notice.undo") });
    view.unmount();
    await waitFor(() => expect(onWake).toHaveBeenCalledTimes(1));
    expect(onWake.mock.calls[0]).toEqual([
      engineer,
      wakeMessage(true),
      wakeThreadMessage("kanban/c.md", true),
      "kanban/c.md",
    ]);
  });

  it("allows Undo during a failed Bot refresh and cancels the delayed manual start", async () => {
    const saveNote = vi.fn<VaultApi["saveNote"]>().mockResolvedValue(saved());
    const onStartCard = vi.fn<NonNullable<BotHomeProps["onStartCard"]>>().mockResolvedValue();
    const list = vi
      .fn<Bots["list"]>()
      .mockResolvedValueOnce({ bots: [engineer], scheduler, card_runner: true })
      .mockRejectedValue(new Error("unavailable"));
    const { props, rerender, unmount } = setup(
      cardsApi({ "kanban/c.md": { status: "blocked", tags: OWN } }),
      { write: writeOf(saveNote), onStartCard, autoVault: false, botsApi: { list } },
    );
    fireEvent.click(await screen.findByRole("button", { name: /A · Ship/ }));
    await screen.findByRole("button", { name: t("kanban.notice.undo") });
    rerender(<BotHome {...props} changes={1} />);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: t("kanban.notice.undo") }));
    await waitFor(() => expect(saveNote).toHaveBeenCalledTimes(2));
    unmount();
    expect(onStartCard).not.toHaveBeenCalled();
  });

  it("keeps the Undo line up after the card has left Needs you", async () => {
    const saveNote = vi.fn<VaultApi["saveNote"]>().mockResolvedValue(saved());
    let status = "blocked";
    const api: Api = {
      entries: async () => listingOf(["kanban/c.md"]),
      metadata: async () => batchOf([item("kanban/c.md", { status, tags: OWN })]),
      note: async () => rawNote(cardSource(status)),
    };
    const props = homeProps(api, { write: writeOf(saveNote) });
    const view = render(<BotHome {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: /A · Ship/ }));
    await screen.findByRole("button", { name: t("kanban.notice.undo") });
    status = "working";
    view.rerender(<BotHome {...props} changes={1} />);
    await waitFor(() => expect(screen.queryByRole("button", { name: /A · Ship/ })).toBeNull());
    expect(screen.getByRole("button", { name: t("kanban.notice.undo") })).toBeTruthy();
    expect(
      screen.getByText(tf("kanban.notice.saved", { title: "c" }), { exact: false }),
    ).toBeTruthy();
  });
});

describe("BotHome Resume", () => {
  it("resumes a stopped card through the run's own Bot and shows the notice", async () => {
    const stopped = botNamed("Engineer", "engineer", {
      card_runs: [
        runOf({
          ref: "kanban/w.md",
          state: "ended",
          started_at: new Date(2026, 10, 9, 23).toISOString(),
          ended_at: new Date(2026, 10, 10, 0, 5).toISOString(),
        }),
      ],
    });
    const api: Api = {
      entries: async () => ({
        entries: [{ ref: "kanban/w.md", modified: new Date(2026, 10, 10, 0).getTime() / 1000 }],
        partial: false,
        partial_reasons: [],
      }),
      metadata: async () => batchOf([item("kanban/w.md", { status: "working", tags: OWN })]),
      note: async () => rawNote(cardSource("working")),
    };
    const onResume = vi
      .fn<(bot: BotRow, ref: string, plain: boolean) => Promise<WakeResult>>()
      .mockResolvedValue("thread");
    setup(api, {
      bot: stopped,
      botsApi: botsOf([stopped]),
      write: writeOf(vi.fn<VaultApi["saveNote"]>()),
      onResume,
      nowMs: new Date(2026, 10, 10, 1).getTime(),
    });
    fireEvent.click(await screen.findByRole("button", { name: /Resume/ }));
    await waitFor(() => expect(onResume).toHaveBeenCalledTimes(1));
    expect(onResume).toHaveBeenCalledWith(stopped, "kanban/w.md", true);
    expect(
      await screen.findByText(tf("kanban.notice.resumed", { bot: "Engineer", title: "w" })),
    ).toBeTruthy();
  });

  it("offers Resume for a stopped card without write and resumes through the run's own Bot", async () => {
    const stopped = botNamed("Engineer", "engineer", {
      card_runs: [
        runOf({
          ref: "kanban/w.md",
          state: "ended",
          started_at: new Date(2026, 10, 9, 23).toISOString(),
          ended_at: new Date(2026, 10, 10, 0, 5).toISOString(),
        }),
      ],
    });
    const api: Api = {
      entries: async () => ({
        entries: [{ ref: "kanban/w.md", modified: new Date(2026, 10, 10, 0).getTime() / 1000 }],
        partial: false,
        partial_reasons: [],
      }),
      metadata: async () => batchOf([item("kanban/w.md", { status: "working", tags: OWN })]),
      note: async () => rawNote(cardSource("working")),
    };
    const onResume = vi
      .fn<(bot: BotRow, ref: string, plain: boolean) => Promise<WakeResult>>()
      .mockResolvedValue("thread");
    setup(api, {
      bot: stopped,
      botsApi: botsOf([stopped]),
      write: null,
      onResume,
      nowMs: new Date(2026, 10, 10, 1).getTime(),
    });
    fireEvent.click(await screen.findByRole("button", { name: /Resume/ }));
    await waitFor(() => expect(onResume).toHaveBeenCalledTimes(1));
    expect(onResume).toHaveBeenCalledWith(stopped, "kanban/w.md", true);
    expect(screen.getByText(t("bots.home.answerInKanban"))).toBeTruthy();
  });

  it("keeps the plain resume_failed line, with no reason, when the plain Resume fails", async () => {
    const stopped = botNamed("Engineer", "engineer", {
      card_runs: [
        runOf({
          ref: "kanban/w.md",
          state: "ended",
          started_at: new Date(2026, 10, 9, 23).toISOString(),
          ended_at: new Date(2026, 10, 10, 0, 5).toISOString(),
        }),
      ],
    });
    const api: Api = {
      entries: async () => ({
        entries: [{ ref: "kanban/w.md", modified: new Date(2026, 10, 10, 0).getTime() / 1000 }],
        partial: false,
        partial_reasons: [],
      }),
      metadata: async () => batchOf([item("kanban/w.md", { status: "working", tags: OWN })]),
      note: async () => rawNote(cardSource("working")),
    };
    const onResume = vi
      .fn<(bot: BotRow, ref: string, plain: boolean) => Promise<WakeResult>>()
      .mockRejectedValue(new CardLineApiError("card_held"));
    setup(api, {
      bot: stopped,
      botsApi: botsOf([stopped]),
      write: writeOf(vi.fn<VaultApi["saveNote"]>()),
      onResume,
      nowMs: new Date(2026, 10, 10, 1).getTime(),
    });
    fireEvent.click(await screen.findByRole("button", { name: /Resume/ }));
    expect(
      await screen.findByText(tf("kanban.notice.resume_failed", { bot: "Engineer", title: "w" })),
    ).toBeTruthy();
  });
});

describe("BotHome hand-offs", () => {
  const PLAIN_SOURCE = "---\ntype: card\nstatus: todo\n---\n";
  const HANDED_SOURCE = `${PLAIN_SOURCE}## Handoff\n- 2026-12-10 · writer · todo · this card · next part · none\n`;
  const homeWith = (source: string) => {
    const stopped = botNamed("Engineer", "engineer", {
      card_runs: [
        runOf({
          ref: "kanban/w.md",
          state: "ended",
          started_at: new Date(2026, 10, 9, 23).toISOString(),
          ended_at: new Date(2026, 10, 10, 0, 5).toISOString(),
        }),
      ],
    });
    const note = vi.fn(async () => rawNote(source));
    const api: Api = {
      entries: async () => ({
        entries: [{ ref: "kanban/w.md", modified: new Date(2026, 10, 10, 0).getTime() / 1000 }],
        partial: false,
        partial_reasons: [],
      }),
      metadata: async () => batchOf([item("kanban/w.md", { status: "todo", tags: OWN })]),
      note,
    };
    setup(api, {
      bot: stopped,
      botsApi: botsOf([stopped]),
      write: writeOf(vi.fn<VaultApi["saveNote"]>()),
      onResume: vi.fn<(bot: BotRow, ref: string, plain: boolean) => Promise<WakeResult>>(),
      nowMs: new Date(2026, 10, 10, 1).getTime(),
    });
    return note;
  };

  it("offers Resume for a todo card whose run ended with no hand-off", async () => {
    homeWith(PLAIN_SOURCE);
    expect(await screen.findByRole("button", { name: /Resume/ })).toBeTruthy();
  });

  it("does not offer Resume for a todo card handed on", async () => {
    homeWith(HANDED_SOURCE);
    // The hand-off read moves the card out of Needs you into Planned in one commit: wait for that.
    await screen.findByRole("button", { name: /Planned/ });
    expect(screen.queryByRole("button", { name: /Resume/ })).toBeNull();
  });
});

describe("BotHome notices", () => {
  it("shows what Resume did beside an answer that was saved before it", async () => {
    const stopped = botNamed("Engineer", "engineer", {
      card_runs: [
        runOf({
          ref: "kanban/w.md",
          state: "ended",
          started_at: new Date(2026, 10, 9, 8).toISOString(),
          ended_at: new Date(2026, 10, 9, 9).toISOString(),
        }),
      ],
    });
    const api = cardsApi({
      "kanban/c.md": { status: "blocked", tags: OWN },
      "kanban/w.md": { status: "working", tags: OWN, title: "Build form" },
    });
    const modified = new Date(2026, 10, 9, 7).getTime() / 1000;
    api.entries = async () => ({
      entries: ["kanban/c.md", "kanban/w.md"].map((ref) => ({ ref, modified })),
      partial: false,
      partial_reasons: [],
    });
    const onResume = vi
      .fn<(bot: BotRow, ref: string, plain: boolean) => Promise<WakeResult>>()
      .mockResolvedValue("failed");
    setup(api, {
      bot: stopped,
      botsApi: botsOf([stopped]),
      write: writeOf(vi.fn<VaultApi["saveNote"]>().mockResolvedValue(saved())),
      onResume,
    });
    fireEvent.click(await screen.findByRole("button", { name: /A · Ship/ }));
    await screen.findByRole("button", { name: t("kanban.notice.undo") });
    fireEvent.click(screen.getByRole("button", { name: /Resume/ }));
    expect(
      await screen.findByText(
        tf("kanban.notice.resume_failed", { bot: "Engineer", title: "Build form" }),
      ),
    ).toBeTruthy();
    // The answer can still be taken back.
    expect(screen.getByRole("button", { name: t("kanban.notice.undo") })).toBeTruthy();
  });
});

describe("BotHome Resume of a code card", () => {
  const stoppedRun = runOf({
    ref: "kanban/w.md",
    state: "ended",
    started_at: new Date(2026, 10, 9, 23).toISOString(),
    ended_at: new Date(2026, 10, 10, 0, 5).toISOString(),
  });
  const codeApi: Api = {
    entries: async () => ({
      entries: [{ ref: "kanban/w.md", modified: new Date(2026, 10, 10, 0).getTime() / 1000 }],
      partial: false,
      partial_reasons: [],
    }),
    metadata: async () =>
      batchOf([item("kanban/w.md", { status: "working", tags: [...OWN, "project/app"] })]),
    note: async () => rawNote(cardSource("working")),
  };

  it("resumes through Start with the owner Bot, never the plain Resume, and shows the notice", async () => {
    const coder = botNamed("Engineer", "engineer", {
      card_runs: [stoppedRun],
    });
    const onStartCard = vi.fn<NonNullable<BotHomeProps["onStartCard"]>>().mockResolvedValue();
    const onResume = vi.fn<(bot: BotRow, ref: string, plain: boolean) => Promise<WakeResult>>();
    setup(codeApi, {
      bot: coder,
      botsApi: botsOf([coder]),
      write: writeOf(vi.fn<VaultApi["saveNote"]>()),
      onResume,
      onStartCard,
      nowMs: new Date(2026, 10, 10, 1).getTime(),
    });
    fireEvent.click(await screen.findByRole("button", { name: /Resume/ }));
    await waitFor(() => expect(onStartCard).toHaveBeenCalledTimes(1));
    expect(onStartCard).toHaveBeenCalledWith(
      expect.objectContaining({ ref: "kanban/w.md", project: "app" }),
      coder.bot_id,
    );
    expect(onResume).not.toHaveBeenCalled();
    expect(
      await screen.findByText(tf("kanban.notice.resumed", { bot: "Engineer", title: "w" })),
    ).toBeTruthy();
  });

  it("says the resume failed, with the refusal's words, when Start is refused", async () => {
    const coder = botNamed("Engineer", "engineer", {
      card_runs: [stoppedRun],
    });
    const onStartCard = vi
      .fn<NonNullable<BotHomeProps["onStartCard"]>>()
      .mockRejectedValue(new CardLineApiError("card_held"));
    setup(codeApi, {
      bot: coder,
      botsApi: botsOf([coder]),
      write: writeOf(vi.fn<VaultApi["saveNote"]>()),
      onStartCard,
      nowMs: new Date(2026, 10, 10, 1).getTime(),
    });
    fireEvent.click(await screen.findByRole("button", { name: /Resume/ }));
    expect(
      await screen.findByText(
        tf("kanban.notice.resume_refused", {
          bot: "Engineer",
          title: "w",
          reason: t("kanban.refusal.card_held"),
        }),
      ),
    ).toBeTruthy();
  });
});

describe("BotHome: a vault card that waits for its first Start", () => {
  const coder = botNamed("Engineer", "engineer");

  it("offers Start under Needs you and says why a Start was refused", async () => {
    const onStartCard = vi
      .fn<NonNullable<BotHomeProps["onStartCard"]>>()
      .mockRejectedValue(new CardLineApiError("card_held"));
    setup(cardsApi({ "kanban/a.md": { status: "todo", tags: [...OWN] } }), {
      bot: coder,
      botsApi: botsOf([coder]),
      onStartCard,
      awaitingStart: new Set(["kanban/a.md"]),
    });
    expect(await screen.findByText(t("kanban.refusal.auto_unapproved"))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect((await screen.findByRole("alert")).textContent).toBe(t("kanban.refusal.card_held"));
    expect(onStartCard).toHaveBeenCalledWith(
      expect.objectContaining({ ref: "kanban/a.md" }),
      coder.bot_id,
    );
  });

  it("says that a review card's check waits for the first Start", async () => {
    setup(cardsApi({ "kanban/a.md": { status: "review", tags: [...OWN] } }), {
      bot: coder,
      botsApi: botsOf([coder]),
      awaitingStart: new Set(["kanban/a.md"]),
    });
    expect(await screen.findByText(t("kanban.needs.review_unapproved"))).toBeTruthy();
  });
});

describe("BotHome: a passed review card whose publish waits", () => {
  const LINE = "- 2026-11-20 · engineer · review · this card · ready for review · none";
  const source =
    "---\ntype: card\nstatus: review\nmodified: 2026-11-20\n---\n\n" +
    "## Summary\nWhat: Ship it.\n\n## Check\nVerdict: PASS\n\n" +
    `## Handoff\n${LINE}\n`;
  const verifier = botNamed("Verifier", "verifier", {
    card_runs: [
      runOf({
        ref: "kanban/r.md",
        kind: "check",
        review_key: createHash("sha256").update(LINE).digest("hex"),
        state: "ended",
        started_at: "2026-11-20T10:00:00.000Z",
        ended_at: "2026-11-20T10:05:00.000Z",
      }),
    ],
  });
  const api: Api = {
    entries: async () => ({
      entries: [{ ref: "kanban/r.md", modified: Date.parse("2026-11-20T10:00:00.000Z") / 1000 }],
      partial: false,
      partial_reasons: [],
    }),
    metadata: async () => batchOf([item("kanban/r.md", { status: "review", tags: OWN })]),
    note: async () => rawNote(source),
  };

  it.each([
    [{ openPr: false, merged: false }, true],
    [{ openPr: true, merged: false }, false],
    [{ openPr: false, merged: true }, false],
  ])("with the copy %o the item says so: %s", async (copy, says) => {
    setup(api, { botsApi: botsOf([engineer, verifier]), cardCopy: () => copy });
    await screen.findByText(t("kanban.card.verifier_pass"));
    expect(screen.queryByText(t("kanban.card.publish_waiting")) !== null).toBe(says);
  });
});

const ordinary = { name: "Vault", policy: "ordinary", active: true } as const;
const ready = (over: Partial<BotRow> = {}) =>
  botNamed("Engineer", "engineer", { workspace: ordinary, ...over });

function wtRow(id: string, ref: string, over: Partial<ProjectRow> = {}): ProjectRow {
  return {
    key: id,
    kind: "worktree",
    worktreeId: id,
    pendingId: null,
    workspaceId: "ws",
    name: id,
    branch: `viki/${id}`,
    purpose: "",
    pinned: false,
    card: { vault_id: "w1", ref },
    origin: "ui",
    bot: false,
    facts: {
      trusted: true,
      phase: "made",
      missing: false,
      merged: false,
      chats: { count: 0, waitingId: null, runningId: null },
      git: null,
    },
    stage: "working",
    action: { kind: "none" },
    error: null,
    ...over,
  };
}
function wtGroup(rows: ProjectRow[], over: Partial<ProjectGroup> = {}): ProjectGroup {
  return {
    workspaceId: "ws",
    name: "viki",
    root: "C:/code/viki",
    gone: false,
    trusted: true,
    mergedCheck: "ok",
    mainChats: { count: 0, waitingId: null, runningId: null },
    base: "origin/main",
    baseRemote: "origin",
    main: { branch: "main", changes: 0, truncated: false },
    rows,
    ...over,
  };
}
const openPull = (id: string): PullProjectRowJson => ({
  worktree_id: id,
  pull: {
    number: 41,
    title: "t",
    url: "https://github.com/o/r/pull/41",
    state: "OPEN",
    is_draft: false,
    review_decision: null,
    head_ref_name: "h",
    head_ref_oid: "a".repeat(40),
    updated_at: null,
    checks: [],
  } satisfies PullJson,
  others: [],
  head_matches: true,
});
const pullRead = (entries: Record<string, PullProjectRowJson> = {}): PullRead => ({
  status: "ok",
  refusal: null,
  byWorktree: new Map(Object.entries(entries)),
});

function workOf(rows: ProjectRow[], over: Partial<BotHomeWork> = {}): BotHomeWork {
  return {
    groups: [wtGroup(rows)],
    pulls: new Map<string, PullRead>(),
    health: new Map<string, HealthRead>(),
    refreshRoots: vi.fn(),
    nudge: vi.fn(),
    onOpenWorktree: vi.fn(),
    ...over,
  };
}

/** Timers that never fire by themselves; `delays()` lists the armed ones. */
function fakeTimers() {
  const armed = new Map<number, number>();
  let next = 1;
  const timers: ProjectsTimers = {
    set: (_callback, ms) => {
      armed.set(next, ms);
      return next++;
    },
    clear: (handle) => {
      armed.delete(handle);
    },
  };
  return { timers, delays: () => [...armed.values()] };
}

/** A plan reading with 38% of the weekly limit used, so the usage line has something to say. */
function limitsOf() {
  const reading: PlanLimitReading = {
    observed_at: new Date().toISOString(),
    status: "allowed",
    limiting: null,
    utilization: null,
    resets_at: null,
    windows: [
      {
        id: "seven_day",
        utilization: 0.38,
        resets_at: Date.now() / 1000 + 3 * 3600,
      },
    ],
  };
  const get = vi.fn(async () => reading);
  return { get, accountApi: { limits: get, startLogin: async () => {} } satisfies AccountApi };
}
const proposal = (id: string, over: Partial<LearningProposal> = {}): LearningProposal => ({
  proposal_id: id,
  op: "lesson_add",
  state: "open",
  claim: `Claim ${id}`,
  target_claim: "",
  why: "",
  evidence: [],
  result_id: null,
  created_at: "2026-11-09T11:00:00.000Z",
  decided_at: null,
  ...over,
});
function learningOf(proposals: LearningProposal[]) {
  const overview = vi.fn(async (botId: string) => ({
    bot_id: botId,
    running: null,
    records_readable: true,
    runs: [],
    proposals,
    records: [],
    tainted_sessions: [],
    episodes: { unreflected: 0, last_finished_at: null },
    legacy_files: 0,
  }));
  const decide = vi.fn(async () => "applied" as const);
  return { overview, decide, api: { overview, decide } as unknown as BotLearningApi };
}

/** Cards by ref; a done card's note carries the given verdict. */
function closedApi(cards: Record<string, Card>, verdicts: Record<string, "PASS" | "FAIL"> = {}) {
  const base = cardsApi(cards);
  const note = vi.fn(async (_id: string, ref: string) =>
    ref in verdicts
      ? { note: { source: `## Check\nVerdict: ${verdicts[ref]}\n`, sha256: SHA } }
      : rawNote(cardSource(cards[ref]?.status ?? "todo")),
  );
  return { api: { ...base, note } as Api, note };
}
const noteRefs = (note: { mock: { calls: unknown[][] } }) => note.mock.calls.map((c) => c[1]);

const follows = (a: Element | null, b: Element | null) =>
  Boolean(a && b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe("BotHome order and the new parts", () => {
  const cards: Record<string, Card> = {
    "kanban/b.md": { status: "blocked", tags: OWN, title: "Fix login" },
    "kanban/w.md": { status: "working", tags: OWN, title: "Build form" },
    "kanban/t.md": { status: "todo", tags: OWN, title: "Plan release" },
    "kanban/d.md": { status: "done", tags: OWN, title: "Ship docs" },
  };
  const allOpen = new Map([
    ["home:planned", true],
    ["home:closed", true],
  ]);

  it("draws header, Usage, Lessons, Needs you, In progress, Planned, Closed, Automations", async () => {
    const u = limitsOf();
    const l = learningOf([proposal("p1")]);
    setup(closedApi(cards).api, {
      bot: ready(),
      botsApi: botsOf([ready()]),
      folds: allOpen,
      accountApi: u.accountApi,
      learningApi: l.api,
      routines: <p className="slot">Routine slot</p>,
    });
    await screen.findByText("Claim p1");
    await screen.findByText(tf("bots.home.usage.plan", { percent: 38 }));
    const r = region();
    const order = [
      r.querySelector(".bot-home-header") ?? within(r).getByText("Engineer"),
      r.querySelector(".bot-home-usage"),
      r.querySelector(".bot-home-lessons"),
      r.querySelector("[data-group=needs]"),
      r.querySelector("[data-group=working]"),
      r.querySelector("[data-group=planned]"),
      r.querySelector("[data-group=closed]"),
      r.querySelector(".slot"),
    ];
    for (const part of order) expect(part).toBeTruthy();
    for (let i = 1; i < order.length; i++)
      expect(follows(order[i - 1] ?? null, order[i] ?? null)).toBe(true);
  });

  it("with none of the new props draws no usage and no lessons and reads nothing extra", async () => {
    setup(closedApi(cards).api, { bot: ready(), botsApi: botsOf([ready()]) });
    await screen.findByText("Build form");
    expect(region().querySelector(".bot-home-usage")).toBeNull();
    expect(region().querySelector(".bot-home-lessons")).toBeNull();
  });

  it("shows a worktree chip under a Needs you card and an In progress card, and opens it", async () => {
    const work = workOf(
      [wtRow("w-needs", "kanban/b.md", { stage: "needs_you" }), wtRow("w-work", "kanban/w.md")],
      { pulls: new Map([["ws", pullRead({ "w-work": openPull("w-work") })]]) },
    );
    setup(closedApi(cards).api, { bot: ready(), botsApi: botsOf([ready()]), work });
    await screen.findByText("Build form");
    const needs = region().querySelector("[data-group=needs]") as HTMLElement;
    const working = region().querySelector("[data-group=working]") as HTMLElement;
    expect(within(needs).getByRole("button", { name: /^w-needs/ })).toBeTruthy();
    const chip = within(working).getByRole("button", { name: /^w-work/ });
    expect(chip.textContent).toContain("#41");
    fireEvent.click(chip);
    expect(work.onOpenWorktree).toHaveBeenCalledWith("ws", "w-work");
    fireEvent.click(within(needs).getByRole("button", { name: /^w-needs/ }));
    expect(work.onOpenWorktree).toHaveBeenCalledWith("ws", "w-needs");
  });

  it("draws no chip for a card without a worktree, for a worktree of another vault, or without work", async () => {
    const stray = wtRow("elsewhere", "kanban/w.md", {
      card: { vault_id: "other", ref: "kanban/w.md" },
    });
    const none = workOf([stray, wtRow("no-card", "kanban/zz.md")]);
    const { unmount } = setup(closedApi(cards).api, {
      bot: ready(),
      botsApi: botsOf([ready()]),
      work: none,
    });
    await screen.findByText("Build form");
    expect(region().querySelector(".worktree-chip")).toBeNull();
    unmount();
    setup(closedApi(cards).api, { bot: ready(), botsApi: botsOf([ready()]) });
    await screen.findByText("Build form");
    expect(region().querySelector(".worktree-chip")).toBeNull();
  });

  it("renders a worktree name as text, never as markup", async () => {
    const name = "<b>boom</b>";
    const work = workOf([wtRow("w-work", "kanban/w.md", { name })]);
    setup(closedApi(cards).api, { bot: ready(), botsApi: botsOf([ready()]), work });
    await screen.findByText("Build form");
    expect(within(region()).getByText(name)).toBeTruthy();
    expect(region().querySelector("b")).toBeNull();
  });

  it("says a card started by itself under Needs you and In progress, never under Planned or Closed", async () => {
    const auto = botNamed("Engineer", "engineer", {
      workspace: ordinary,
      card_runs: ["b", "w", "t", "d"].map((c) => runOf({ ref: `kanban/${c}.md`, auto: true })),
    });
    setup(closedApi(cards).api, { bot: auto, botsApi: botsOf([auto]), folds: allOpen });
    await screen.findByText("Build form");
    const words = t("kanban.card.started_itself");
    const inGroup = (id: string) =>
      within(region().querySelector(`[data-group=${id}]`) as HTMLElement).queryAllByText(words);
    expect(inGroup("needs")).toHaveLength(1);
    expect(inGroup("working")).toHaveLength(1);
    expect(inGroup("planned")).toHaveLength(0);
    expect(inGroup("closed")).toHaveLength(0);
  });

  it("says nothing for a card whose run did not start by itself", async () => {
    const plain = botNamed("Engineer", "engineer", {
      workspace: ordinary,
      card_runs: [runOf({ ref: "kanban/w.md" })],
    });
    setup(closedApi(cards).api, { bot: plain, botsApi: botsOf([plain]) });
    await screen.findByText("Build form");
    expect(screen.queryByText(t("kanban.card.started_itself"))).toBeNull();
  });
});

describe("BotHome closed results", () => {
  const closed = (n: number): Record<string, Card> =>
    Object.fromEntries(
      Array.from({ length: n }, (_, i) => [
        `kanban/c${i + 1}.md`,
        { status: "done", tags: OWN, title: `Closed ${i + 1}` },
      ]),
    );
  const verdicts = (n: number): Record<string, "PASS"> =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`kanban/c${i + 1}.md`, "PASS"]));
  const open = new Map([["home:closed", true]]);
  const noteCalls = (note: ReturnType<typeof closedApi>["note"]) =>
    noteRefs(note).filter((ref) => String(ref).startsWith("kanban/c"));

  it("reads no closed body while Closed is folded", async () => {
    const { api, note } = closedApi(closed(2), verdicts(2));
    setup(api, { bot: ready(), botsApi: botsOf([ready()]) });
    await screen.findByRole("button", { name: /^Closed/ });
    await act(async () => {});
    expect(noteCalls(note)).toEqual([]);
  });

  it("reads the shown closed rows once Closed is open, and says how each ended", async () => {
    const { api, note } = closedApi(closed(2), verdicts(2));
    setup(api, { bot: ready(), botsApi: botsOf([ready()]), folds: open });
    await waitFor(() =>
      expect(screen.getAllByText(t("kanban.card.reported_pass"))).toHaveLength(2),
    );
    expect(screen.queryByText(t("kanban.card.verifier_pass"))).toBeNull();
    expect(noteCalls(note)).toEqual(["kanban/c1.md", "kanban/c2.md"]);
  });

  it("reads only the five shown rows, the rest after Show more, and each note once", async () => {
    const { api, note } = closedApi(closed(8), verdicts(8));
    setup(api, { bot: ready(), botsApi: botsOf([ready()]), folds: open });
    await waitFor(() =>
      expect(screen.getAllByText(t("kanban.card.reported_pass"))).toHaveLength(5),
    );
    expect(noteCalls(note)).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: tf("bots.home.showMore", { count: 3 }) }));
    await waitFor(() =>
      expect(screen.getAllByText(t("kanban.card.reported_pass"))).toHaveLength(8),
    );
    expect(noteCalls(note)).toHaveLength(8);
    expect(new Set(noteCalls(note)).size).toBe(8);
  });

  it("puts the sent-back count and the pull request on a closed row", async () => {
    const sent = botNamed("Engineer", "engineer", {
      workspace: ordinary,
      card_runs: [runOf({ ref: "kanban/c1.md", fixes: 1, state: "ended" })],
    });
    const merged = wtRow("w-done", "kanban/c1.md", { stage: "merged" });
    const work = workOf([merged]);
    const { api } = closedApi(closed(1), verdicts(1));
    setup(api, { bot: sent, botsApi: botsOf([sent]), folds: open, work });
    expect(await screen.findByText(t("bots.home.result.sentOnce"), { exact: false })).toBeTruthy();
  });

  it("hides a closed result immediately when the changed note cannot be read", async () => {
    const { api, note } = closedApi(closed(1), verdicts(1));
    let modified = 120;
    const current = {
      ...api,
      entries: async () => ({ ...listingOf([]), entries: [{ ref: "kanban/c1.md", modified }] }),
    };
    const { rerender, props } = setup(current, {
      bot: ready(),
      botsApi: botsOf([ready()]),
      folds: open,
    });
    await screen.findByText(t("kanban.card.reported_pass"));
    modified += 1;
    note.mockRejectedValue(new Error("unavailable"));
    rerender(<BotHome {...props} changes={1} />);
    await waitFor(() => expect(note).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(t("kanban.card.reported_pass"))).toBeNull();
  });

  it("draws no result when the body cannot be read", async () => {
    const { api } = closedApi(closed(1), verdicts(1));
    const failing = { ...api, note: vi.fn().mockRejectedValue(new Error("down")) } as Api;
    setup(failing, { bot: ready(), botsApi: botsOf([ready()]), folds: open });
    await screen.findByText("Closed 1");
    await act(async () => {});
    expect(screen.queryByText(t("kanban.card.verifier_pass"))).toBeNull();
    expect(screen.queryByText(t("kanban.card.reported_pass"))).toBeNull();
  });
});

describe("BotHome reads while shown", () => {
  const cards: Record<string, Card> = {
    "kanban/w.md": { status: "working", tags: OWN, title: "Build form" },
  };
  const rows = () => [wtRow("w-work", "kanban/w.md")];

  it("asks for roots, health and pull requests when shown, and not when hidden", async () => {
    const u = limitsOf();
    const l = learningOf([]);
    const askPulls = vi.fn();
    const work = workOf(rows(), { askPulls });
    const props = {
      bot: ready(),
      botsApi: botsOf([ready()]),
      work,
      accountApi: u.accountApi,
      learningApi: l.api,
      shown: false,
    };
    const view = setup(closedApi(cards).api, props);
    await screen.findByText("Build form");
    await act(async () => {});
    expect(work.refreshRoots).not.toHaveBeenCalled();
    expect(work.nudge).not.toHaveBeenCalled();
    expect(askPulls).not.toHaveBeenCalled();
    expect(u.get).not.toHaveBeenCalled();
    expect(l.overview).not.toHaveBeenCalled();
    expect(region().querySelector(".bot-home-usage")).toBeNull();
    view.rerender(<BotHome {...view.props} {...props} shown={true} />);
    await waitFor(() => expect(askPulls).toHaveBeenCalledWith("ws"));
    expect(work.refreshRoots).toHaveBeenCalledTimes(1);
    expect(work.nudge).toHaveBeenCalledWith(["ws"]);
    await waitFor(() => expect(u.get).toHaveBeenCalledTimes(1));
    expect(l.overview).toHaveBeenCalledTimes(1);
  });

  it("asks at most four projects", async () => {
    const many = ["p1", "p2", "p3", "p4", "p5", "p6"];
    const refs = many.map((_p, i) => `kanban/w${i}.md`);
    const api = cardsApi(
      Object.fromEntries(refs.map((ref) => [ref, { status: "working", tags: OWN, title: ref }])),
    );
    const groups = many.map((p, i) =>
      wtGroup([wtRow(`wt${i}`, refs[i] ?? "", { workspaceId: p })], { workspaceId: p }),
    );
    const work = workOf([], { groups });
    setup(api, { bot: ready(), botsApi: botsOf([ready()]), work });
    await waitFor(() => expect(work.nudge).toHaveBeenCalled());
    expect(work.nudge).toHaveBeenLastCalledWith(["p1", "p2", "p3", "p4"]);
  });

  describe("which projects are asked", () => {
    // Three closed projects sit before the two working ones in the store's order.
    const refs = ["c1", "c2", "c3", "c4", "c5"].map((c) => `kanban/${c}.md`);
    const projectOf = ["c1", "c1", "c2", "c2", "c3"];
    const cardSet: Record<string, Card> = {
      ...Object.fromEntries(refs.map((ref) => [ref, { status: "done", tags: OWN, title: ref }])),
      "kanban/w1.md": { status: "working", tags: OWN, title: "Work one" },
      "kanban/w2.md": { status: "working", tags: OWN, title: "Work two" },
    };
    const workWith = () => {
      const closedGroups = refs.map((ref, i) =>
        wtGroup([wtRow(`cw${i}`, ref, { workspaceId: projectOf[i] ?? "" })], {
          workspaceId: projectOf[i] ?? "",
        }),
      );
      const workGroups = ["w1", "w2"].map((p) =>
        wtGroup([wtRow(`${p}-wt`, `kanban/${p}.md`, { workspaceId: p })], { workspaceId: p }),
      );
      return workOf([], { groups: [...closedGroups, ...workGroups] });
    };

    it("asks only the working projects while Closed is folded", async () => {
      const work = workWith();
      setup(closedApi(cardSet).api, { bot: ready(), botsApi: botsOf([ready()]), work });
      await screen.findByText("Work one");
      await waitFor(() => expect(work.nudge).toHaveBeenCalled());
      expect(work.nudge).toHaveBeenLastCalledWith(["w1", "w2"]);
    });

    it("adds the drawn closed rows' projects after the working ones, cut at four", async () => {
      const work = workWith();
      setup(closedApi(cardSet).api, {
        bot: ready(),
        botsApi: botsOf([ready()]),
        work,
        folds: new Map([["home:closed", true]]),
      });
      await screen.findByText("Work one");
      await waitFor(() => expect(work.nudge).toHaveBeenCalled());
      expect(work.nudge).toHaveBeenLastCalledWith(["w1", "w2", "c1", "c2"]);
    });
  });

  it("keeps the 60 s timer only while shown and only while a chip's pull request is open", async () => {
    const clock = fakeTimers();
    const work = workOf(rows());
    const props = { bot: ready(), botsApi: botsOf([ready()]), timers: clock.timers };
    const view = setup(closedApi(cards).api, { ...props, work });
    await screen.findByText("Build form");
    expect(clock.delays()).toEqual([]);
    const settled = workOf(rows(), {
      pulls: new Map([["ws", pullRead({ "w-work": openPull("w-work") })]]),
    });
    view.rerender(<BotHome {...view.props} {...props} work={settled} />);
    await waitFor(() => expect(clock.delays()).toEqual([PULL_OPEN_MS]));
    view.rerender(<BotHome {...view.props} {...props} work={settled} shown={false} />);
    await waitFor(() => expect(clock.delays()).toEqual([]));
  });

  it("reads usage and lessons again on a new cue", async () => {
    const u = limitsOf();
    const l = learningOf([]);
    const props = {
      bot: ready(),
      botsApi: botsOf([ready()]),
      accountApi: u.accountApi,
      learningApi: l.api,
      cue: "a:1",
    };
    const view = setup(closedApi(cards).api, props);
    await waitFor(() => expect(l.overview).toHaveBeenCalledTimes(1));
    view.rerender(<BotHome {...view.props} {...props} cue="a:2" />);
    await waitFor(() => expect(l.overview).toHaveBeenCalledTimes(2));
    expect(u.get).toHaveBeenCalledTimes(2);
  });

  it("draws no usage or lessons and reads nothing for a Bot of another vault", async () => {
    const away = botNamed("Engineer", "engineer", { workspace_id: "w2", workspace: ordinary });
    const u = limitsOf();
    const l = learningOf([proposal("p1")]);
    const work = workOf(rows());
    setup(closedApi(cards).api, {
      bot: away,
      botsApi: botsOf([away]),
      work,
      accountApi: u.accountApi,
      learningApi: l.api,
      nextRuns: ["2026-11-09T13:00:00.000Z"],
    });
    await act(async () => {});
    expect(region().querySelector(".bot-home-usage")).toBeNull();
    expect(region().querySelector(".bot-home-lessons")).toBeNull();
    expect(u.get).not.toHaveBeenCalled();
    expect(l.overview).not.toHaveBeenCalled();
    expect(work.refreshRoots).not.toHaveBeenCalled();
    expect(work.nudge).not.toHaveBeenCalled();
  });
});

describe("BotHome lessons", () => {
  const cards: Record<string, Card> = {
    "kanban/w.md": { status: "working", tags: OWN, title: "Build form" },
  };

  it("applies a new lesson in place and reads the list again", async () => {
    const l = learningOf([proposal("p1")]);
    setup(closedApi(cards).api, { bot: ready(), botsApi: botsOf([ready()]), learningApi: l.api });
    await screen.findByText("Claim p1");
    fireEvent.click(within(region()).getByRole("button", { name: t("bots.learning.apply") }));
    await waitFor(() => expect(l.decide).toHaveBeenCalledWith("p1", "apply"));
    await waitFor(() => expect(l.overview).toHaveBeenCalledTimes(2));
  });

  it.each(["protected", "existing_readonly"] as const)(
    "allows lessons but no owner facts in a %s vault",
    async (policy) => {
      const workspace = { name: "Vault", policy, active: true };
      const bot = botNamed("Engineer", "engineer", { workspace });
      const l = learningOf([proposal("p1"), proposal("p2", { op: "profile_add" })]);
      setup(closedApi(cards).api, { bot, botsApi: botsOf([bot]), learningApi: l.api });
      await act(async () => {});
      const home = within(region());
      expect(home.getByRole("button", { name: t("bots.home.lessons.open") })).toBeTruthy();
      fireEvent.click(home.getByRole("button", { name: t("bots.learning.apply") }));
      expect(l.decide).toHaveBeenCalledWith("p1", "apply");
    },
  );

  it("sends the owner to Learning for an inactive vault", async () => {
    const workspace = { name: "Vault", policy: "ordinary", active: false } as const;
    const bot = botNamed("Engineer", "engineer", { workspace });
    const l = learningOf([proposal("p1")]);
    const { props } = setup(closedApi(cards).api, {
      bot,
      botsApi: botsOf([bot]),
      learningApi: l.api,
    });
    await screen.findByText("Claim p1");
    expect(within(region()).queryByRole("button", { name: t("bots.learning.apply") })).toBeNull();
    fireEvent.click(within(region()).getByRole("button", { name: t("bots.home.lessons.open") }));
    expect(props.onShowBot).toHaveBeenCalledWith("team");
  });

  it("sends the owner to Learning for an archived profile", async () => {
    const base = ready();
    const archived = {
      ...base,
      profile: { ...(base.profile as NonNullable<BotRow["profile"]>), archived: true },
    } as BotRow;
    const l = learningOf([proposal("p1")]);
    const { props } = setup(closedApi(cards).api, {
      bot: archived,
      botsApi: botsOf([archived]),
      learningApi: l.api,
    });
    await screen.findByText("Claim p1");
    expect(within(region()).queryByRole("button", { name: t("bots.learning.apply") })).toBeNull();
    fireEvent.click(within(region()).getByRole("button", { name: t("bots.home.lessons.open") }));
    expect(props.onShowBot).toHaveBeenCalledWith("team");
  });

  it("names a lesson's source by the card whose run held the session, else labelOf", async () => {
    const SOURCE = "aaaaaaaa-2222-4333-8444-555555555555";
    const OTHER = "bbbbbbbb-2222-4333-8444-555555555555";
    const bot = ready({ card_runs: [runOf({ ref: "kanban/w.md", session_id: SOURCE })] });
    const l = learningOf([
      proposal("p1", {
        claim: "From a card",
        evidence: [{ session_id: SOURCE, quote: null }],
      }),
      proposal("p2", {
        claim: "From a chat",
        created_at: "2026-11-09T10:00:00.000Z",
        evidence: [{ session_id: OTHER, quote: null }],
      }),
    ]);
    const labelOf = (id: string) => (id === OTHER ? "Weekly sync" : null);
    setup(closedApi(cards).api, {
      bot,
      botsApi: botsOf([bot]),
      learningApi: l.api,
      labelOf,
    });
    await screen.findByText("From a card");
    expect(screen.getByText(/From “Build form”/)).toBeTruthy();
    expect(screen.getByText(/From “Weekly sync”/)).toBeTruthy();
  });

  it("renders a lesson's words as text", async () => {
    const l = learningOf([proposal("p1", { claim: "<i>never</i>" })]);
    setup(closedApi(cards).api, { bot: ready(), botsApi: botsOf([ready()]), learningApi: l.api });
    await screen.findByText("<i>never</i>");
    expect(region().querySelector("i")).toBeNull();
  });
});

describe("BotHome heal view", () => {
  const REF = "kanban/w.md";
  const guard = { timeout: HANG_GUARD_MS };
  const worker = botNamed("Engineer", "engineer", {
    card_runs: [
      runOf({
        ref: REF,
        state: "ended",
        started_at: new Date(2026, 10, 9, 23).toISOString(),
        ended_at: new Date(2026, 10, 10, 0, 5).toISOString(),
      }),
    ],
  });
  // Ops ran on the card after the worker stopped: its ended run is the card's newest run.
  const ops = botNamed("Ops", "ops", {
    card_runs: [
      runOf({
        ref: REF,
        state: "ended",
        started_at: new Date(2026, 10, 10, 0, 10).toISOString(),
        ended_at: new Date(2026, 10, 10, 0, 20).toISOString(),
      }),
    ],
  });
  const api: Api = {
    entries: async () => ({
      entries: [{ ref: REF, modified: new Date(2026, 10, 10, 0).getTime() / 1000 }],
      partial: false,
      partial_reasons: [],
    }),
    metadata: async () => batchOf([item(REF, { status: "working", tags: OWN })]),
    note: async () => rawNote(cardSource("working")),
  };
  const view = (away: string[]): HealView => ({
    workspaceId: "w1",
    stopped: new Set([REF]),
    away: new Set(away),
    chips: new Map(),
  });
  const props = (heal: HealView | null | undefined, over: Partial<BotHomeProps> = {}) => ({
    bot: worker,
    botsApi: botsOf([worker, ops]),
    write: null,
    nowMs: new Date(2026, 10, 10, 1).getTime(),
    ...(heal === undefined ? {} : { heal }),
    ...over,
  });

  it("leaves a card in away out of Needs you and lists it again once it leaves away", async () => {
    const onResume = vi.fn<(bot: BotRow, ref: string, plain: boolean) => Promise<WakeResult>>();
    const base = homeProps(api, props(view([REF]), { onResume }));
    const home = render(<BotHome {...base} />);
    await waitFor(() => expect(within(region()).queryByText(/Needs you/)).toBeNull(), guard);
    await screen.findByText("w", undefined, guard);
    expect(screen.queryByRole("button", { name: /Resume/ })).toBeNull();
    home.rerender(<BotHome {...base} heal={view([])} />);
    expect(await screen.findByRole("button", { name: /Resume/ }, guard)).toBeTruthy();
  });

  it("keeps the original worker's actions when Ops is the newest Kanban entry", async () => {
    const writer = { ...worker, kanban_runs: [], kanban_workers: worker.card_runs ?? [] };
    const latest = { ...ops, kanban_runs: ops.card_runs ?? [] };
    const onResume = vi.fn<NonNullable<BotHomeProps["onResume"]>>().mockResolvedValue("thread");
    setup(
      api,
      props(view([]), {
        bot: writer,
        onResume,
        write: writeOf(vi.fn<VaultApi["saveNote"]>()),
        botsApi: { list: async () => ({ bots: [writer, latest], scheduler, card_runner: true }) },
      }),
    );
    const resume = await screen.findByRole("button", { name: /Resume/ }, guard);
    expect(screen.getByRole("button", { name: t("kanban.needs.review_as_is") })).toBeTruthy();
    fireEvent.click(resume);
    await waitFor(() => expect(onResume).toHaveBeenCalledWith(writer, REF, true), guard);
  });

  it("resumes through the worker run's Bot, not an ended Ops run", async () => {
    const onResume = vi
      .fn<(bot: BotRow, ref: string, plain: boolean) => Promise<WakeResult>>()
      .mockResolvedValue("thread");
    setup(api, props(view([]), { onResume }));
    fireEvent.click(await screen.findByRole("button", { name: /Resume/ }, guard));
    await waitFor(() => expect(onResume).toHaveBeenCalledTimes(1), guard);
    expect(onResume).toHaveBeenCalledWith(worker, REF, true);
  });
});
