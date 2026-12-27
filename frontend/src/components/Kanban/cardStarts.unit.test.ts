import { describe, expect, it } from "vitest";
import type { BotCardRun, BotRow } from "../../clients/messaging/botsApi";
import { TEAM } from "../Bots/team";
import { reviewKey } from "./cardChecks";
import {
  attemptId,
  startActions as decide,
  handOffNote,
  type KeptStart,
  keyedSession,
  MAX_AUTO_CARDS,
  MAX_WAITS,
  type StartAction,
  type StartActionsInput,
  stateText,
  type WaitContext,
  waitContext,
  waitState,
} from "./cardStarts";
import { type CardRead, handoffKeyText, readCard } from "./kanbanBody";
import type { KanbanCard, KanbanLane, KanbanListing } from "./kanbanCards";

const WORKSPACE = "w1";
const PROJECT_WS = "p1";
const SLUG = "demo";
const HANDOFF = "- 2026-12-10 · chief · todo · this card · passed on · none";
const K1 = "1".repeat(64);
const K2 = "2".repeat(64);
const S1 = "11111111-1111-4111-8111-111111111111";

/** A card file; `handoff` adds a hand-off marker line, `waits` a front matter `waits:` line. */
function cardSource(
  over: {
    handoff?: boolean | string;
    waits?: readonly string[];
    status?: string;
    check?: string;
  } = {},
): string {
  const lines = ["---", "type: card", `status: ${over.status ?? "todo"}`];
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
  if (over.handoff) lines.push("## Handoff", over.handoff === true ? HANDOFF : over.handoff, "");
  return lines.join("\n");
}

const CLOSED = cardSource({
  status: "done",
  handoff: "- 2026-12-01 · owner · done · this card · approved · none",
});
function bodyOf(source: string): CardRead {
  const read = readCard({ note: { source, sha256: "a".repeat(64) } });
  if (read === null) throw new Error("unreadable test card");
  return read;
}

/** `startActions` with a plain body for every todo card and no hashes, unless the input has them. */
function startActions(
  input: Omit<StartActionsInput, "bodies" | "archive" | "hashes" | "sessions"> &
    Partial<Pick<StartActionsInput, "bodies" | "archive" | "hashes" | "sessions">>,
): StartAction[] {
  const todo = input.lanes.find((lane) => lane.id === "todo")?.cards ?? [];
  return decide({
    bodies: new Map(todo.map((card) => [card.ref, bodyOf(cardSource())])),
    archive: new Map(),
    hashes: new Map(),
    sessions: new Map(),
    ...input,
  });
}

/** The kept start of each ref (an unkeyed first start unless told otherwise). */
function keptOf(...refs: string[]): ReadonlyMap<string, KeptStart> {
  return new Map(refs.map((ref) => [ref, { startKey: null, message: "first" } as KeptStart]));
}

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
      { ref: "kanban/b.md", card: b, bot: engineer, startKey: null, message: "first" },
      { ref: "kanban/a.md", card: a, bot: engineer, startKey: null, message: "first" },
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
    const verifier = bot("verifier", {
      runs: [
        run("kanban/check.md", { kind: "check" }),
        run("kanban/routine.md", { kind: "routine" }),
      ],
    });
    const out = startActions({
      workspaceId: WORKSPACE,
      bots: [engineer, verifier],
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
    expect(refs(startActions({ ...input, kept: keptOf("kanban/a.md") }))).toEqual(["kanban/a.md"]);
  });

  it("N1: a replayed card holds its slot, so a fresh card that sorts first cannot take it", () => {
    const base = {
      workspaceId: WORKSPACE,
      lanes: [lane("todo", [card("kanban/a.md"), card("kanban/b.md")])],
      // A was edited later than B, so a fresh B sorts first.
      listing: listingOf({ "kanban/b.md": 1, "kanban/a.md": 2 }),
      projects: PROJECTS,
      autoIds: AUTO,
      kept: keptOf("kanban/a.md"),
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
      kept: keptOf("kanban/ended.md", "kanban/owner.md", "kanban/check.md"),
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
    const verifier = bot("verifier", { runs: [run("kanban/z.md", { auto: true, kind: "check" })] });
    expect(refs(startActions({ ...base, bots: [worker, verifier] }))).toEqual(["kanban/a.md"]);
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
      skip: new Set([attemptId(WORKSPACE, "kanban/a.md", null)]),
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

const REF = "kanban/a.md";
const ENDED = { state: "ended", ended_at: "2026-12-06T09:30:00.000Z" } as const;

/** One todo card `kanban/a.md` with `source` and `runs`, its state text hashed to K1 and its keyed
 * session derived as S1 unless `ready` says otherwise. */
function scene(
  source: string,
  runs: BotCardRun[] = [],
  ready: { hash?: boolean; session?: boolean } = {},
): StartActionsInput {
  const a = card(REF);
  const hashes = new Map(ready.hash === false ? [] : [[stateText(a, source), K1]]);
  const sessions = new Map(ready.session === false ? [] : [[attemptId(WORKSPACE, REF, K1), S1]]);
  return {
    workspaceId: WORKSPACE,
    bots: [bot("engineer", { runs })],
    projects: PROJECTS,
    autoIds: AUTO,
    lanes: [lane("todo", [a])],
    listing: listingOf({ [REF]: 100 }),
    bodies: new Map([[REF, bodyOf(source)]]),
    archive: new Map(),
    hashes,
    sessions,
  };
}

const startOf = (input: StartActionsInput) =>
  decide(input).map(({ ref, startKey, message }) => ({ ref, startKey, message }));

describe("startActions v2 table (the first row that matches wins)", () => {
  it("row 1: a card whose owner seat has no Bot is skipped", () => {
    const input = scene(cardSource());
    const lonely = { ...input, lanes: [lane("todo", [card(REF, { owners: ["researcher"] })])] };
    expect(startOf(lonely)).toEqual([]);
    expect(startOf(input)).toEqual([{ ref: REF, startKey: null, message: "first" }]);
  });

  it("row 2: a code card outside autoIds, or a plain card without autoVault, is skipped", () => {
    const code = scene(cardSource());
    expect(startOf({ ...code, autoIds: new Set(["p2"]), autoVault: true })).toEqual([]);
    const plain = { ...code, lanes: [lane("todo", [card(REF, { project: null })])] };
    expect(startOf(plain)).toEqual([]);
    expect(startOf({ ...plain, autoVault: true })).toEqual([
      { ref: REF, startKey: null, message: "first" },
    ]);
  });

  it("row 3: a card with no body read is skipped, even with a kept live claim", () => {
    const input = scene(cardSource());
    expect(startOf({ ...input, bodies: new Map() })).toEqual([]);
    const claimed = scene(cardSource(), [run(REF, { auto: true })]);
    const replay = { ...claimed, kept: keptOf(REF) };
    expect(startOf(replay)).toEqual([{ ref: REF, startKey: null, message: "first" }]);
    expect(startOf({ ...replay, bodies: new Map() })).toEqual([]);
  });

  it("row 4: a live newest run replays only a kept live auto claim, with the kept key and message", () => {
    const claimed = scene(cardSource({ handoff: true }), [run(REF, { auto: true })]);
    expect(startOf(claimed)).toEqual([]);
    const kept = new Map([[REF, { startKey: K1, message: "handoff" } as KeptStart]]);
    expect(startOf({ ...claimed, kept })).toEqual([{ ref: REF, startKey: K1, message: "handoff" }]);
    // An owner's Start (not auto) or a check run is no automatic claim to replay.
    const owner = scene(cardSource(), [run(REF)]);
    expect(startOf({ ...owner, kept: keptOf(REF) })).toEqual([]);
    const check = scene(cardSource(), [run(REF, { auto: true, kind: "check" })]);
    expect(startOf({ ...check, kept: keptOf(REF) })).toEqual([]);
  });

  it("row 4: a Bot-thread run is not a run, live or ended", () => {
    const input = scene(cardSource(), [run(REF, { kind: "thread" })]);
    expect(startOf(input)).toEqual([{ ref: REF, startKey: null, message: "first" }]);
  });

  it("row 5: a card whose waits are not met is skipped, with or without a marker or a run", () => {
    const waits = ["Dep"];
    const dep = (status: string) => card("kanban/Dep.md", { status });
    for (const source of [cardSource({ waits }), cardSource({ waits, handoff: true })]) {
      const base = scene(source, [], {});
      const waiting = { ...base, lanes: [...base.lanes, lane("working", [dep("working")])] };
      expect(startOf(waiting)).toEqual([]);
      const done = {
        ...base,
        bodies: new Map(base.bodies).set("kanban/Dep.md", bodyOf(CLOSED)),
        lanes: [...base.lanes, lane("done", [dep("done")])],
      };
      expect(startOf(done)).toHaveLength(1);
    }
    // After an ended run the same wait gates the hand-off start.
    const ended = scene(cardSource({ waits, handoff: true }), [run(REF, ENDED)]);
    const working = { ...ended, lanes: [...ended.lanes, lane("working", [dep("working")])] };
    expect(startOf(working)).toEqual([]);
    const done = {
      ...ended,
      bodies: new Map(ended.bodies).set("kanban/Dep.md", bodyOf(CLOSED)),
      lanes: [...ended.lanes, lane("done", [dep("done")])],
    };
    expect(startOf(done)).toEqual([{ ref: REF, startKey: K1, message: "wait_over" }]);
  });

  it("row 6: a marked card waits for its start key hash and its keyed session; an unmarked one needs neither", () => {
    const marked = cardSource({ handoff: true });
    expect(startOf(scene(marked, [], { hash: false }))).toEqual([]);
    expect(startOf(scene(marked, [], { session: false }))).toEqual([]);
    expect(startOf(scene(marked))).toEqual([{ ref: REF, startKey: K1, message: "first" }]);
    expect(startOf(scene(cardSource(), [], { hash: false, session: false }))).toEqual([
      { ref: REF, startKey: null, message: "first" },
    ]);
  });

  it("row 7: no run visible starts, keyed when the marker is present, message first", () => {
    expect(startOf(scene(cardSource({ handoff: true })))).toEqual([
      { ref: REF, startKey: K1, message: "first" },
    ]);
    expect(startOf(scene(cardSource()))).toEqual([{ ref: REF, startKey: null, message: "first" }]);
    // Another Bot's thread run leaves the card with no run.
    const thread = scene(cardSource({ handoff: true }), [run(REF, { kind: "thread", ...ENDED })]);
    expect(startOf(thread)).toEqual([{ ref: REF, startKey: K1, message: "first" }]);
  });

  it("row 8: an ended run and no marker is skipped, even when its waits are met", () => {
    expect(startOf(scene(cardSource(), [run(REF, ENDED)]))).toEqual([]);
    expect(
      startOf(scene(cardSource({ waits: [] }), [run(REF, { kind: "check", ...ENDED })])),
    ).toEqual([]);
  });

  it("row 9: an ended run and a marker starts with the key, handoff or wait_over", () => {
    const ended = [run(REF, { session_id: "other-session", ...ENDED })];
    expect(startOf(scene(cardSource({ handoff: true }), ended))).toEqual([
      { ref: REF, startKey: K1, message: "handoff" },
    ]);
    const waits = scene(cardSource({ handoff: true, waits: ["Dep"] }), ended);
    const done = {
      ...waits,
      bodies: new Map(waits.bodies).set("kanban/Dep.md", bodyOf(CLOSED)),
      lanes: [...waits.lanes, lane("done", [card("kanban/Dep.md", { status: "done" })])],
    };
    expect(startOf(done)).toEqual([{ ref: REF, startKey: K1, message: "wait_over" }]);
  });

  it("row 9: a visible run that holds the key's session means the hand-off already started", () => {
    const held = [run(REF, { session_id: S1, ...ENDED })];
    expect(startOf(scene(cardSource({ handoff: true }), held))).toEqual([]);
    // The check run of another Bot in that session counts too.
    const verifier = {
      ...scene(cardSource({ handoff: true })),
      bots: [bot("engineer"), bot("verifier", { runs: held })],
    };
    expect(startOf(verifier)).toEqual([]);
  });

  it("row 10: an attempt in skip is dropped, and a refused key does not block a new key", () => {
    const marked = cardSource({ handoff: true });
    const refused = new Set([attemptId(WORKSPACE, REF, K1)]);
    expect(startOf({ ...scene(marked), skip: refused })).toEqual([]);
    // The hand-off changed: its state text hashes to K2, a different attempt.
    const next = scene(marked);
    const text = stateText(card(REF), marked);
    const again = {
      ...next,
      hashes: new Map([[text, K2]]),
      sessions: new Map([[attemptId(WORKSPACE, REF, K2), S1]]),
    };
    expect(startOf({ ...again, skip: refused })).toEqual([
      { ref: REF, startKey: K2, message: "first" },
    ]);
    // Unkeyed attempts and replays are filtered by their own ids.
    const plain = scene(cardSource());
    expect(startOf({ ...plain, skip: new Set([attemptId(WORKSPACE, REF, null)]) })).toEqual([]);
    expect(startOf({ ...plain, skip: refused })).toHaveLength(1);
    const claimed = { ...scene(marked, [run(REF, { auto: true })]), skip: refused };
    const kept = new Map([[REF, { startKey: K1, message: "first" } as KeptStart]]);
    expect(startOf({ ...claimed, kept })).toEqual([]);
  });

  it("the cap is shared by replays, keyed and unkeyed starts: replays first, then oldest", () => {
    const [a, b, c] = ["a", "b", "c"].map((name) => card(`kanban/${name}.md`));
    const sources = {
      a: cardSource({ handoff: true }),
      b: cardSource(),
      c: cardSource({ handoff: true }),
    };
    const cards = [a, b, c] as KanbanCard[];
    const base: StartActionsInput = {
      workspaceId: WORKSPACE,
      bots: [bot("engineer", { runs: [run("kanban/c.md", { auto: true })] })],
      projects: PROJECTS,
      autoIds: AUTO,
      lanes: [lane("todo", cards)],
      listing: listingOf({ "kanban/a.md": 3, "kanban/b.md": 2, "kanban/c.md": 9 }),
      bodies: new Map(cards.map((x, i) => [x.ref, bodyOf(Object.values(sources)[i] ?? "")])),
      archive: new Map(),
      hashes: new Map([[stateText(card("kanban/a.md"), sources.a), K1]]),
      sessions: new Map([[attemptId(WORKSPACE, "kanban/a.md", K1), S1]]),
      kept: new Map([["kanban/c.md", { startKey: K2, message: "handoff" } as KeptStart]]),
    };
    // C replays (and holds a slot), so one fresh card is left: B, older than A.
    expect(startOf(base)).toEqual([
      { ref: "kanban/c.md", startKey: K2, message: "handoff" },
      { ref: "kanban/b.md", startKey: null, message: "first" },
    ]);
    // Another live automatic card takes the last slot: only the replay goes.
    const z = bot("engineer", {
      runs: [run("kanban/c.md", { auto: true }), run("kanban/z.md", { auto: true })],
    });
    expect(startOf({ ...base, bots: [z] }).map((action) => action.ref)).toEqual(["kanban/c.md"]);
  });
});

describe("waitState", () => {
  const DONE = card("kanban/Done.md", { status: "done" });
  const dated = Date.parse("2026-12-06T09:10:00.000Z") / 1000;
  const reviewSource = (verdict: string | null) =>
    cardSource({
      status: "review",
      handoff: "- 2026-12-06 · writer · review · this card · ready · none",
      ...(verdict === null ? {} : { check: verdict }),
    });

  function ctxOf(
    over: {
      cards?: KanbanCard[];
      archive?: Record<string, { ref: string; status: string | null; read?: CardRead }>;
      bodies?: Record<string, string>;
      hashes?: [string, string][];
      runs?: BotCardRun[];
    } = {},
  ): WaitContext {
    const cards = over.cards ?? [];
    return waitContext({
      workspaceId: WORKSPACE,
      bots: [bot("verifier", { runs: over.runs ?? [] })],
      lanes: [lane("todo", cards)],
      listing: listingOf(Object.fromEntries(cards.map((c) => [c.ref, dated]))),
      bodies: new Map(Object.entries(over.bodies ?? {}).map(([ref, src]) => [ref, bodyOf(src)])),
      archive: new Map(Object.entries(over.archive ?? {})),
      hashes: new Map(over.hashes ?? []),
    });
  }

  const waits = (...names: string[]) => cardSource({ waits: names });

  it("a card with no waits is met", () => {
    expect(waitState(cardSource(), ctxOf())).toEqual({ state: "met", card: null });
  });

  it("a waits line that is empty is met, one that gives no name is dead", () => {
    const front = (line: string) => `---\ntype: card\nstatus: todo\n${line}\n---\n\n## Summary\n`;
    for (const empty of ["waits:", 'waits: ""', "waits: ''", "waits: []"]) {
      expect(waitState(front(empty), ctxOf()).state).toBe("met");
    }
    for (const bad of ["waits: A and B", 'waits: "Part A"', "waits:\n  - Part A\n  - Part B"]) {
      expect(waitState(front(bad), ctxOf())).toEqual({ state: "dead", card: null });
    }
  });

  it("a block list of links waits for its cards", () => {
    const source = '---\nstatus: todo\nwaits:\n  - "[[Done]]"\n  - "[[Nowhere]]"\n---\n';
    expect(waitState(source, ctxOf({ cards: [DONE] }))).toEqual({ state: "dead", card: "Nowhere" });
  });

  it("a done card needs proof or an owner closing line", () => {
    expect(waitState(waits("Done"), ctxOf({ cards: [DONE] })).state).toBe("waiting");
    expect(
      waitState(waits("Done"), ctxOf({ cards: [DONE], bodies: { [DONE.ref]: CLOSED } })),
    ).toEqual({
      state: "met",
      card: null,
    });
  });

  it.each([" Done.md", "Done .md", "Done.markdown", "Done.MD"])(
    "resolves a waits link to the completed card %s",
    (file) => {
      const done = card(`kanban/${file}`, { status: "done" });
      const ctx = ctxOf({ cards: [done], bodies: { [done.ref]: CLOSED } });
      expect(waitState(waits("Done"), ctx).state).toBe("met");
      expect(waitState(waits(" Done "), ctx).state).toBe("met");
    },
  );

  it.each([" Done.md", "Done .md", "Done.markdown", "Done.MD"])(
    "an exact waiting card wins over a completed alias %s in either order",
    (file) => {
      const exact = card("kanban/Done.md", { status: "working" });
      const alias = card(`kanban/${file}`, { status: "done" });
      for (const cards of [
        [exact, alias],
        [alias, exact],
      ]) {
        const ctx = ctxOf({ cards });
        expect(ctx.cards.get("Done")?.ref).toBe(exact.ref);
        expect(waitState(waits("Done"), ctx).state).toBe("waiting");
      }
    },
  );

  it("ambiguous active aliases cannot complete a wait or fall through to an archive", () => {
    const a = card("kanban/ Done.md", { status: "working" });
    const b = card("kanban/Done.markdown", { status: "done" });
    const archive = { Done: { ref: "90-archive/kanban/Done.md", status: "done" } };
    for (const cards of [
      [a, b],
      [b, a],
    ]) {
      expect(waitState(waits("Done"), ctxOf({ cards, archive })).state).toBe("waiting");
    }
  });

  it("waits require current proof and either a closing line or a landed commit", () => {
    const review = card("kanban/Review.md", { status: "review" });
    const pass = reviewSource("Verdict: PASS");
    const key = handoffKeyText(pass) ?? "";
    const check = run(review.ref, { kind: "check", review_key: K1, ...ENDED });
    const met = ctxOf({
      cards: [review],
      bodies: { [review.ref]: pass },
      hashes: [[key, K1]],
      runs: [check],
    });
    expect(waitState(waits("Review"), met).state).toBe("waiting");
    const proven = { ...check, proof_key: K2, check_context: K1, verdict: "PROVEN" as const };
    for (const completion of [undefined, "verifier"] as const) {
      const read: CardRead = {
        ...bodyOf(pass),
        proofKey: K2,
        checkContext: K1,
        ...(completion ? { completion } : {}),
      };
      expect(
        waitState(waits("Review"), {
          ...met,
          cards: new Map([["Review", { ...review, status: "done" }]]),
          bodies: new Map([[review.ref, read]]),
          bots: [bot("verifier", { runs: [proven] })],
        }).state,
      ).toBe(completion ? "met" : "waiting");
    }
    for (const [landing, landing_reason] of [
      ["waiting"],
      ["trunk_red"],
      ["merged"],
      ["merged", "base_unproven"],
      ["merged_other"],
    ] as const) {
      const code = {
        ...proven,
        head_oid: "a".repeat(40),
        landing,
        ...(landing_reason ? { landing_reason } : {}),
      };
      expect(
        waitState(waits("Review"), {
          ...met,
          bodies: new Map([[review.ref, { ...bodyOf(pass), proofKey: K2, checkContext: K1 }]]),
          bots: [bot("verifier", { runs: [code] })],
        }).state,
      ).toBe(landing === "merged" && !landing_reason ? "met" : "waiting");
    }
    // The same review with a FAIL verdict, no check run, or no hash yet is still waiting.
    const fail = reviewSource("Verdict: FAIL");
    const failKey = handoffKeyText(fail) ?? "";
    expect(
      waitState(
        waits("Review"),
        ctxOf({
          cards: [review],
          bodies: { [review.ref]: fail },
          hashes: [[failKey, K1]],
          runs: [check],
        }),
      ),
    ).toEqual({ state: "waiting", card: "Review" });
    expect(
      waitState(
        waits("Review"),
        ctxOf({ cards: [review], bodies: { [review.ref]: pass }, hashes: [[key, K1]] }),
      ),
    ).toEqual({ state: "waiting", card: "Review" });
    expect(
      waitState(
        waits("Review"),
        ctxOf({ cards: [review], bodies: { [review.ref]: pass }, runs: [check] }),
      ),
    ).toEqual({ state: "waiting", card: "Review" });
  });

  it("a cancelled card is dead, and so is a missing one", () => {
    const cancelled = card("kanban/Gone.md", { status: "cancelled" });
    expect(waitState(waits("Gone"), ctxOf({ cards: [cancelled] }))).toEqual({
      state: "dead",
      card: "Gone",
    });
    expect(waitState(waits("Nowhere"), ctxOf())).toEqual({ state: "dead", card: "Nowhere" });
  });

  it("an archived done card also needs proof or an owner closing line", () => {
    const archive = (status: string | null) => ({
      Old: { ref: "90-archive/kanban/Old.md", status },
    });
    expect(waitState(waits("Old"), ctxOf({ archive: archive("done") })).state).toBe("waiting");
    expect(
      waitState(
        waits("Old"),
        ctxOf({ archive: { Old: { ...archive("done").Old, read: bodyOf(CLOSED) } } }),
      ).state,
    ).toBe("met");
    expect(waitState(waits("Old"), ctxOf({ archive: archive("cancelled") })).state).toBe("dead");
    expect(waitState(waits("Old"), ctxOf({ archive: archive("review") })).state).toBe("waiting");
    expect(waitState(waits("Old"), ctxOf({ archive: archive(null) })).state).toBe("waiting");
    // A card in kanban/ wins over the archive's copy of the name.
    const open = card("kanban/Old.md", { status: "working" });
    expect(waitState(waits("Old"), ctxOf({ cards: [open], archive: archive("done") })).state).toBe(
      "waiting",
    );
  });

  it("more than MAX_WAITS names is dead, exactly MAX_WAITS is judged", () => {
    const names = Array.from({ length: MAX_WAITS + 1 }, (_, i) => `Card ${i}`);
    const cards = names.map((name) => card(`kanban/${name}.md`, { status: "done" }));
    expect(waitState(waits(...names), ctxOf({ cards }))).toEqual({ state: "dead", card: null });
    expect(
      waitState(
        waits(...names.slice(0, MAX_WAITS)),
        ctxOf({ cards, bodies: Object.fromEntries(cards.map((card) => [card.ref, CLOSED])) }),
      ).state,
    ).toBe("met");
  });

  it("the first dead name wins over the first waiting one", () => {
    const working = card("kanban/Busy.md", { status: "working" });
    const cancelled = card("kanban/Gone.md", { status: "cancelled" });
    const cards = [DONE, working, cancelled];
    expect(waitState(waits("Done", "Busy", "Gone"), ctxOf({ cards }))).toEqual({
      state: "dead",
      card: "Gone",
    });
    expect(
      waitState(waits("Done", "Busy"), ctxOf({ cards, bodies: { [DONE.ref]: CLOSED } })),
    ).toEqual({
      state: "waiting",
      card: "Busy",
    });
    // With two of a kind, the first one in the waits line is named.
    const second = [working, card("kanban/Later.md", { status: "todo" }), cancelled];
    expect(waitState(waits("Later", "Busy"), ctxOf({ cards: second }))).toEqual({
      state: "waiting",
      card: "Later",
    });
    expect(waitState(waits("Gone", "Nowhere"), ctxOf({ cards: second }))).toEqual({
      state: "dead",
      card: "Gone",
    });
  });
});

describe("handOffNote", () => {
  const todo = card(REF, { owners: ["engineer"] });
  const met = { state: "met", card: null } as const;
  const marked = cardSource({ handoff: true });

  it("is waiting, naming the card, while the waits are not met", () => {
    expect(
      handOffNote(todo, marked, { state: "waiting", card: "Dep" }, [bot("engineer")], WORKSPACE),
    ).toEqual({ kind: "waiting", card: "Dep" });
    expect(
      handOffNote(todo, marked, { state: "dead", card: "Gone" }, [bot("engineer")], WORKSPACE),
    ).toEqual({ kind: "waiting", card: "Gone" });
  });

  it("is handed, naming the owner Bot, else the owner seat, for a todo card with the marker", () => {
    const named = bot("engineer");
    if (named.profile) named.profile.identity.name = "Quill";
    expect(handOffNote(todo, marked, met, [named], WORKSPACE)).toEqual({
      kind: "handed",
      bot: "Quill",
    });
    expect(handOffNote(todo, marked, met, [], WORKSPACE)).toEqual({
      kind: "handed",
      bot: "engineer",
    });
  });

  it("is none without the marker or for a card that is not todo", () => {
    expect(handOffNote(todo, cardSource(), met, [bot("engineer")], WORKSPACE)).toBeNull();
    const working = card(REF, { status: "working" });
    expect(handOffNote(working, marked, met, [bot("engineer")], WORKSPACE)).toBeNull();
  });
});

describe("the keyed session and the state text", () => {
  it("keyedSession matches the server's pinned vector", async () => {
    const vault = "11111111-1111-4111-8111-111111111111";
    const key = "4ba69735ca53765ed6a709edb56c6ea236b7193a3b29a6b390c346f0f4340e4e";
    await expect(keyedSession(vault, "kanban/Write the brief.md", key)).resolves.toBe(
      "b6cc85f9-dcc4-4280-987d-ce76843dde06",
    );
  });

  it("every derived session is a version 4, variant 1 UUID", async () => {
    for (let i = 0; i < 32; i++) {
      const id = await keyedSession(WORKSPACE, REF, String(i).repeat(64).slice(0, 64));
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
  });

  it("the state text of a card with no Handoff and no waits is its owners between newlines", async () => {
    const text = stateText(card(REF, { owners: ["writer"] }), cardSource());
    expect(text).toBe("\nwriter\n");
    await expect(reviewKey(text)).resolves.toBe(
      "de85152f0398d892c585d340146fd9976799bfe096d4b253f95947412ae08f5c",
    );
  });

  it("the state text joins the worker Handoff lines, owners and waits", () => {
    const source = cardSource({ handoff: true, waits: ["A", "B"] });
    expect(stateText(card(REF, { owners: ["writer", "verifier"] }), source)).toBe(
      `${HANDOFF}\nwriter,verifier\nA,B`,
    );
  });
});
