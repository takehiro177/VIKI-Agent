import { describe, expect, it } from "vitest";
import type { BotCardRun, BotRow } from "../../clients/messaging/botsApi";
import { TEAM } from "../Bots/team";
import { MAX_AUTO_CARDS, startActions } from "./cardStarts";
import type { KanbanCard, KanbanLane, KanbanListing } from "./kanbanCards";

const WORKSPACE = "w1";
const PROJECT_WS = "p1";
const SLUG = "demo";

const seatProfileId = (seat: string): string => TEAM.find((s) => s.seat === seat)?.profileId ?? "";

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

function bot(seat: string, over: { runs?: BotCardRun[]; workspace?: string } = {}): BotRow {
  return {
    bot_id: `bot-${seat}`,
    profile_id: seatProfileId(seat),
    workspace_id: over.workspace ?? WORKSPACE,
    profile: {
      revision: 1,
      archived: false,
      identity: { name: seat, purpose: "", avatar_asset_id: null, accent: "blue", shape: "circle" },
    },
    card_runs: over.runs ?? [],
  } as BotRow;
}

/** `project: null` leaves the card's project out. */
function card(
  ref: string,
  over: Partial<Omit<KanbanCard, "project">> & { project?: string | null } = {},
): KanbanCard {
  const { project = SLUG, ...rest } = over;
  return {
    ref,
    title: ref,
    owners: ["engineer"],
    ...(project === null ? {} : { project }),
    status: "todo",
    ageDays: 0,
    stale: false,
    unread: null,
    ...rest,
  };
}

function listingOf(modified: Record<string, number>): KanbanListing {
  return {
    refs: Object.keys(modified),
    modified: new Map(Object.entries(modified)),
    partial: false,
    reasons: [],
    omitted: 0,
  };
}

const lane = (id: KanbanLane["id"], cards: KanbanCard[]): KanbanLane => ({ id, cards });
const AUTO = new Set([PROJECT_WS]);
const PROJECTS: ReadonlyMap<string, string> = new Map([[SLUG, PROJECT_WS]]);

function refs(actions: { ref: string }[]): string[] {
  return actions.map((action) => action.ref);
}

describe("startActions", () => {
  it("MAX_AUTO_CARDS is 2", () => {
    expect(MAX_AUTO_CARDS).toBe(2);
  });

  it("starts nothing for the empty set of switched-on projects", () => {
    const engineer = bot("engineer");
    const out = startActions({
      workspaceId: WORKSPACE,
      bots: [engineer],
      lanes: [lane("todo", [card("kanban/a.md")])],
      listing: listingOf({ "kanban/a.md": 10 }),
      projects: PROJECTS,
      autoIds: new Set(),
    });
    expect(out).toEqual([]);
  });

  it("offers todo cards oldest change first, with the card and its owner Bot", () => {
    const engineer = bot("engineer");
    const a = card("kanban/a.md");
    const b = card("kanban/b.md");
    const out = startActions({
      workspaceId: WORKSPACE,
      bots: [engineer],
      lanes: [lane("todo", [a, b])],
      listing: listingOf({ "kanban/a.md": 200, "kanban/b.md": 100 }),
      projects: PROJECTS,
      autoIds: AUTO,
    });
    expect(out).toEqual([
      { ref: "kanban/b.md", card: b, bot: engineer },
      { ref: "kanban/a.md", card: a, bot: engineer },
    ]);
  });

  it("a card with no modified time comes last; ties keep listing order", () => {
    const engineer = bot("engineer");
    const out = startActions({
      workspaceId: WORKSPACE,
      bots: [engineer],
      lanes: [lane("todo", [card("kanban/n.md"), card("kanban/x.md"), card("kanban/y.md")])],
      listing: listingOf({ "kanban/x.md": 5, "kanban/y.md": 5 }),
      projects: PROJECTS,
      autoIds: AUTO,
    });
    expect(refs(out)).toEqual(["kanban/x.md", "kanban/y.md"]);
  });

  it("only the todo lane: a working or review card is never offered", () => {
    const engineer = bot("engineer");
    const out = startActions({
      workspaceId: WORKSPACE,
      bots: [engineer],
      lanes: [
        lane("todo", []),
        lane("working", [card("kanban/w.md", { status: "working" })]),
        lane("review", [card("kanban/r.md", { status: "review" })]),
      ],
      listing: listingOf({ "kanban/w.md": 1, "kanban/r.md": 2 }),
      projects: PROJECTS,
      autoIds: AUTO,
    });
    expect(out).toEqual([]);
  });

  it("leaves out a card that fails startTarget: no project, several, no owner Bot, project not registered", () => {
    const engineer = bot("engineer");
    const out = startActions({
      workspaceId: WORKSPACE,
      bots: [engineer],
      lanes: [
        lane("todo", [
          card("kanban/none.md", { project: null }),
          card("kanban/many.md", { project: null, severalProjects: true }),
          card("kanban/seat.md", { owners: ["researcher"] }),
          card("kanban/other.md", { project: "other" }),
          card("kanban/ok.md"),
        ]),
      ],
      listing: listingOf({
        "kanban/none.md": 1,
        "kanban/many.md": 2,
        "kanban/seat.md": 3,
        "kanban/other.md": 4,
        "kanban/ok.md": 5,
      }),
      projects: PROJECTS,
      autoIds: AUTO,
    });
    expect(refs(out)).toEqual(["kanban/ok.md"]);
  });

  it("AC-10: the card's project tag picks the project, whichever Bot owns the card", () => {
    const engineer = bot("engineer");
    const input = {
      workspaceId: WORKSPACE,
      bots: [engineer],
      lanes: [lane("todo", [card("kanban/a.md"), card("kanban/b.md", { project: "other" })])],
      listing: listingOf({ "kanban/a.md": 1, "kanban/b.md": 2 }),
    };
    // Only the project of the card's own tag counts: a is in the switched-on project p2, b in p1.
    const projects = new Map([
      [SLUG, "p2"],
      ["other", PROJECT_WS],
    ]);
    expect(refs(startActions({ ...input, projects, autoIds: new Set(["p2"]) }))).toEqual([
      "kanban/a.md",
    ]);
    expect(refs(startActions({ ...input, projects, autoIds: AUTO }))).toEqual(["kanban/b.md"]);
  });

  it("leaves out a card whose project slug is not registered, or whose project is not switched on", () => {
    const input = {
      workspaceId: WORKSPACE,
      bots: [bot("engineer")],
      lanes: [lane("todo", [card("kanban/a.md")])],
      listing: listingOf({ "kanban/a.md": 1 }),
    };
    expect(startActions({ ...input, projects: new Map(), autoIds: AUTO })).toEqual([]);
    expect(startActions({ ...input, projects: PROJECTS, autoIds: new Set(["p2"]) })).toEqual([]);
  });

  it("leaves out a card that has a task, check, fix or routine run, live or ended, of any Bot", () => {
    const engineer = bot("engineer", {
      runs: [run("kanban/live.md"), run("kanban/ended.md", { state: "ended", ended_at: "x" })],
    });
    const checker = bot("checker", {
      runs: [
        run("kanban/check.md", { kind: "check" }),
        run("kanban/routine.md", { kind: "routine" }),
      ],
    });
    const out = startActions({
      workspaceId: WORKSPACE,
      bots: [engineer, checker],
      lanes: [
        lane("todo", [
          card("kanban/live.md"),
          card("kanban/ended.md"),
          card("kanban/check.md"),
          card("kanban/routine.md"),
          card("kanban/new.md"),
        ]),
      ],
      listing: listingOf({
        "kanban/live.md": 1,
        "kanban/ended.md": 2,
        "kanban/check.md": 3,
        "kanban/routine.md": 4,
        "kanban/new.md": 5,
      }),
      projects: PROJECTS,
      autoIds: AUTO,
    });
    expect(refs(out)).toEqual(["kanban/new.md"]);
  });

  it("offers a card whose only runs are Bot-thread runs, live or ended (one Bot handing it to another)", () => {
    const chief = bot("chief", {
      runs: [
        run("kanban/ended.md", { kind: "thread", state: "ended", ended_at: "x" }),
        run("kanban/live.md", { kind: "thread" }),
      ],
    });
    const out = startActions({
      workspaceId: WORKSPACE,
      bots: [bot("engineer"), chief],
      lanes: [lane("todo", [card("kanban/ended.md"), card("kanban/live.md")])],
      listing: listingOf({ "kanban/ended.md": 1, "kanban/live.md": 2 }),
      projects: PROJECTS,
      autoIds: AUTO,
    });
    expect(refs(out)).toEqual(["kanban/ended.md", "kanban/live.md"]);
  });

  it("R1: a kept card whose newest run is a live auto task run is let through for its replay", () => {
    const engineer = bot("engineer", {
      runs: [run("kanban/a.md", { auto: true }), run("kanban/b.md", { auto: true })],
    });
    const input = {
      workspaceId: WORKSPACE,
      bots: [engineer],
      lanes: [lane("todo", [card("kanban/a.md"), card("kanban/b.md"), card("kanban/c.md")])],
      listing: listingOf({ "kanban/a.md": 1, "kanban/b.md": 2, "kanban/c.md": 3 }),
      projects: PROJECTS,
      autoIds: AUTO,
    };
    // Two live auto runs fill the cap, and neither card is kept: nothing starts.
    expect(startActions(input)).toEqual([]);
    // A is kept: its own run no longer takes the slot it replays into, so A goes (and only A).
    expect(refs(startActions({ ...input, kept: new Set(["kanban/a.md"]) }))).toEqual([
      "kanban/a.md",
    ]);
  });

  it("N1: a replayed card holds its slot, so a fresh card that sorts first cannot take it", () => {
    const base = {
      workspaceId: WORKSPACE,
      lanes: [lane("todo", [card("kanban/a.md"), card("kanban/b.md")])],
      // A was edited later than B, so a fresh B sorts first.
      listing: listingOf({ "kanban/b.md": 1, "kanban/a.md": 2 }),
      projects: PROJECTS,
      autoIds: AUTO,
      kept: new Set(["kanban/a.md"]),
    };
    // Another live automatic card Z and the replayed A fill both places: only A goes.
    const full = bot("engineer", {
      runs: [run("kanban/a.md", { auto: true }), run("kanban/z.md", { auto: true })],
    });
    expect(refs(startActions({ ...base, bots: [full] }))).toEqual(["kanban/a.md"]);
    // Alone, A goes first and B takes the one place left.
    const alone = bot("engineer", { runs: [run("kanban/a.md", { auto: true })] });
    expect(refs(startActions({ ...base, bots: [alone] }))).toEqual(["kanban/a.md", "kanban/b.md"]);
  });

  it("R1: a kept card is not let through when its newest run is not a live auto task run", () => {
    const ended = { state: "ended", ended_at: "2026-12-06T09:30:00.000Z" } as const;
    const engineer = bot("engineer", {
      runs: [
        run("kanban/ended.md", { auto: true, ...ended }),
        run("kanban/owner.md"),
        run("kanban/check.md", { auto: true, kind: "check" }),
      ],
    });
    const out = startActions({
      workspaceId: WORKSPACE,
      bots: [engineer],
      lanes: [
        lane("todo", [card("kanban/ended.md"), card("kanban/owner.md"), card("kanban/check.md")]),
      ],
      listing: listingOf({ "kanban/ended.md": 1, "kanban/owner.md": 2, "kanban/check.md": 3 }),
      projects: PROJECTS,
      autoIds: AUTO,
      kept: new Set(["kanban/ended.md", "kanban/owner.md", "kanban/check.md"]),
    });
    expect(out).toEqual([]);
  });

  it("a run of a Bot in another workspace does not count against this one", () => {
    const engineer = bot("engineer");
    const stranger = bot("engineer", { workspace: "w2", runs: [run("kanban/a.md")] });
    const out = startActions({
      workspaceId: WORKSPACE,
      bots: [engineer, stranger],
      lanes: [lane("todo", [card("kanban/a.md")])],
      listing: listingOf({ "kanban/a.md": 1 }),
      projects: PROJECTS,
      autoIds: AUTO,
    });
    expect(refs(out)).toEqual(["kanban/a.md"]);
  });

  it("offers at most MAX_AUTO_CARDS, fewer by the live auto runs", () => {
    const cards = ["a", "b", "c", "d"].map((name) => card(`kanban/${name}.md`));
    const modified = { "kanban/a.md": 1, "kanban/b.md": 2, "kanban/c.md": 3, "kanban/d.md": 4 };
    const base = {
      workspaceId: WORKSPACE,
      lanes: [lane("todo", cards)],
      listing: listingOf(modified),
      projects: PROJECTS,
    };

    expect(refs(startActions({ ...base, bots: [bot("engineer")], autoIds: AUTO }))).toEqual([
      "kanban/a.md",
      "kanban/b.md",
    ]);

    const one = bot("engineer", { runs: [run("kanban/z.md", { auto: true })] });
    expect(refs(startActions({ ...base, bots: [one], autoIds: AUTO }))).toEqual(["kanban/a.md"]);

    const two = bot("engineer", {
      runs: [run("kanban/y.md", { auto: true }), run("kanban/z.md", { auto: true })],
    });
    expect(startActions({ ...base, bots: [two], autoIds: AUTO })).toEqual([]);
  });

  it("counts only live auto runs: an owner's start, an ended auto run and a second kind do not", () => {
    const cards = [card("kanban/a.md"), card("kanban/b.md"), card("kanban/c.md")];
    const base = {
      workspaceId: WORKSPACE,
      lanes: [lane("todo", cards)],
      listing: listingOf({ "kanban/a.md": 1, "kanban/b.md": 2, "kanban/c.md": 3 }),
      projects: PROJECTS,
      autoIds: AUTO,
    };
    const engineer = bot("engineer", {
      runs: [
        run("kanban/x.md"),
        run("kanban/y.md", { auto: true, state: "ended", ended_at: "2026-12-06T09:30:00.000Z" }),
      ],
    });
    expect(refs(startActions({ ...base, bots: [engineer] }))).toEqual([
      "kanban/a.md",
      "kanban/b.md",
    ]);

    // One card's auto run seen under two Bots (a task and its check) is still one card.
    const worker = bot("engineer", { runs: [run("kanban/z.md", { auto: true })] });
    const checker = bot("checker", { runs: [run("kanban/z.md", { auto: true, kind: "check" })] });
    expect(refs(startActions({ ...base, bots: [worker, checker] }))).toEqual(["kanban/a.md"]);
  });

  it("a skipped card is passed over before the cap, so it does not use a slot", () => {
    const cards = ["a", "b", "c"].map((name) => card(`kanban/${name}.md`));
    const out = startActions({
      workspaceId: WORKSPACE,
      bots: [bot("engineer")],
      lanes: [lane("todo", cards)],
      listing: listingOf({ "kanban/a.md": 1, "kanban/b.md": 2, "kanban/c.md": 3 }),
      projects: PROJECTS,
      autoIds: AUTO,
      skip: new Set(["kanban/a.md"]),
    });
    expect(refs(out)).toEqual(["kanban/b.md", "kanban/c.md"]);
  });

  describe("plain cards (no project tag)", () => {
    const plain = (name: string) => card(`kanban/${name}.md`, { project: null });
    const base = (cards: KanbanCard[], modified: Record<string, number>) => ({
      workspaceId: WORKSPACE,
      bots: [bot("engineer")],
      lanes: [lane("todo", cards)],
      listing: listingOf(modified),
      projects: PROJECTS,
    });

    it("starts a plain todo card only with autoVault", () => {
      const input = base([plain("p")], { "kanban/p.md": 1 });
      expect(startActions({ ...input, autoIds: AUTO })).toEqual([]);
      expect(startActions({ ...input, autoIds: AUTO, autoVault: false })).toEqual([]);
      expect(refs(startActions({ ...input, autoIds: AUTO, autoVault: true }))).toEqual([
        "kanban/p.md",
      ]);
    });

    it("with empty autoIds and autoVault, starts the plain card only", () => {
      const input = base([card("kanban/c.md"), plain("p")], { "kanban/c.md": 1, "kanban/p.md": 2 });
      expect(refs(startActions({ ...input, autoIds: new Set(), autoVault: true }))).toEqual([
        "kanban/p.md",
      ]);
    });

    it("code and plain cards share MAX_AUTO_CARDS", () => {
      const input = base([card("kanban/c.md"), plain("p"), plain("q")], {
        "kanban/c.md": 1,
        "kanban/p.md": 2,
        "kanban/q.md": 3,
      });
      expect(refs(startActions({ ...input, autoIds: AUTO, autoVault: true }))).toEqual([
        "kanban/c.md",
        "kanban/p.md",
      ]);
      const one = bot("engineer", { runs: [run("kanban/z.md", { auto: true })] });
      expect(refs(startActions({ ...input, bots: [one], autoIds: AUTO, autoVault: true }))).toEqual(
        ["kanban/c.md"],
      );
    });
  });
});
