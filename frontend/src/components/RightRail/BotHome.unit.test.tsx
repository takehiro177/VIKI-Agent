import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  BotCardRun,
  BotDeliveryReceipt,
  BotRow,
  BotsApi,
} from "../../clients/messaging/botsApi";
import { t, tf } from "../../i18n/t";
import type { DisplayMetadata } from "../../state/noteMetadata";
import type {
  VaultApi,
  VaultMetadataBatch,
  VaultMetadataItem,
  VaultSaveOutcome,
} from "../../state/vaultApi";
import type { BotStatus } from "../Bots/botStatus";
import { TEAM } from "../Bots/team";
import { KanbanView } from "../Kanban/KanbanView";
import { wakeThreadMessage } from "../Kanban/kanbanMessage";
import type { KanbanWrite, WakeResult } from "../Kanban/useCardAnswer";
import { BotHome, type BotHomeProps } from "./BotHome";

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
  api: { saveNote },
  workspaceId: "w1",
  policyRevision: 1,
  rootPhysicalId: "root-1",
});
const saved = (): VaultSaveOutcome => ({
  operation_id: "op-1",
  status: "saved",
  cleanup_pending: false,
});

/** Cards by ref: status, tags and an optional display title. */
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
          t("kanban.wake.message"),
          wakeThreadMessage("kanban/c.md"),
          "kanban/c.md",
        ]);
      }
    },
  );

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
      .fn<(bot: BotRow, ref: string) => Promise<WakeResult>>()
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
    expect(onResume).toHaveBeenCalledWith(stopped, "kanban/w.md");
    expect(
      await screen.findByText(tf("kanban.notice.resumed", { bot: "Engineer", title: "w" })),
    ).toBeTruthy();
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
      code_folder: { workspace_id: "c1", name: "app", slug: "app" },
    });
    const onStartCard = vi.fn<NonNullable<BotHomeProps["onStartCard"]>>().mockResolvedValue();
    const onResume = vi.fn<(bot: BotRow, ref: string) => Promise<WakeResult>>();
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

  it("says the resume failed when Start is refused", async () => {
    const coder = botNamed("Engineer", "engineer", {
      card_runs: [stoppedRun],
      code_folder: { workspace_id: "c1", name: "app", slug: "app" },
    });
    const onStartCard = vi
      .fn<NonNullable<BotHomeProps["onStartCard"]>>()
      .mockRejectedValue(new Error("card_held"));
    setup(codeApi, {
      bot: coder,
      botsApi: botsOf([coder]),
      write: writeOf(vi.fn<VaultApi["saveNote"]>()),
      onStartCard,
      nowMs: new Date(2026, 10, 10, 1).getTime(),
    });
    fireEvent.click(await screen.findByRole("button", { name: /Resume/ }));
    expect(
      await screen.findByText(tf("kanban.notice.resume_failed", { bot: "Engineer", title: "w" })),
    ).toBeTruthy();
  });

  it("keeps the plain Resume for a code card its Bot isn't granted", async () => {
    const plain = botNamed("Engineer", "engineer", { card_runs: [stoppedRun] });
    const onStartCard = vi.fn<NonNullable<BotHomeProps["onStartCard"]>>();
    const onResume = vi
      .fn<(bot: BotRow, ref: string) => Promise<WakeResult>>()
      .mockResolvedValue("thread");
    setup(codeApi, {
      bot: plain,
      botsApi: botsOf([plain]),
      write: writeOf(vi.fn<VaultApi["saveNote"]>()),
      onResume,
      onStartCard,
      nowMs: new Date(2026, 10, 10, 1).getTime(),
    });
    fireEvent.click(await screen.findByRole("button", { name: /Resume/ }));
    await waitFor(() => expect(onResume).toHaveBeenCalledTimes(1));
    expect(onStartCard).not.toHaveBeenCalled();
  });
});
