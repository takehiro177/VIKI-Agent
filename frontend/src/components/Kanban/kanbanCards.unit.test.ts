import { describe, expect, it } from "vitest";
import type { BotCardRun, BotRow } from "../../clients/messaging/botsApi";
import type { DisplayMetadata } from "../../state/noteMetadata";
import type { VaultMetadataItem } from "../../state/vaultApi";
import type { CardRead } from "./kanbanBody";
import {
  type CardRunView,
  cardRuns,
  cardStopped,
  KANBAN_BODY_CAP,
  type KanbanCard,
  type KanbanListing,
  kanbanAttention,
  kanbanBodyRefs,
  kanbanLanes,
  kanbanListing,
  kanbanNeedsYou,
  kanbanReadRefs,
  kanbanStopped,
  needsYouSet,
  runStopped,
  type StartKeys,
  type StopRule,
  startTarget,
  wakeTarget,
} from "./kanbanCards";

function bot(
  id: string,
  profileId: string,
  name: string | null,
  workspace = "w1",
  runs?: BotCardRun[],
): BotRow {
  return {
    bot_id: id,
    profile_id: profileId,
    workspace_id: workspace,
    profile: name
      ? {
          revision: 1,
          archived: false,
          identity: {
            name,
            purpose: "",
            avatar_asset_id: null,
            accent: "slate",
            shape: "rounded",
          },
        }
      : null,
    ...(runs === undefined ? {} : { card_runs: runs }),
  } as BotRow;
}

/** A minimal `BotCardRun`, defaulting to an already-ended task run. */
function run(ref: string, over: Partial<BotCardRun> = {}): BotCardRun {
  return {
    ref,
    kind: "task",
    review_key: null,
    fixes: 0,
    state: "ended",
    started_at: "2026-11-17T08:00:00.000Z",
    ended_at: "2026-11-17T10:00:00.000Z",
    ...over,
  };
}

/** A bare `KanbanCard`, for `runStopped`/`kanbanStopped` tests that don't need `kanbanLanes`. */
function bareCard(status: string | null, ref = "kanban/x.md"): KanbanCard {
  return {
    ref,
    title: "t",
    owners: [],
    status,
    ageDays: null,
    stale: false,
    unread: null,
  };
}

const meta = (over: Partial<DisplayMetadata> = {}): DisplayMetadata => ({
  state: "ready",
  frontmatter_state: "ready",
  heading_state: "absent",
  display_title: null,
  title_source: null,
  tags: [],
  type: null,
  status: null,
  ...over,
});
const item = (
  ref: string,
  over: Partial<VaultMetadataItem> = {},
  m: Partial<DisplayMetadata> | null = {},
): VaultMetadataItem => ({
  ref,
  state: "ready",
  reason: null,
  read_bytes: 1,
  display_metadata: m === null ? null : meta(m),
  ...over,
});
const NOW = new Date(2026, 10, 9, 12).getTime();
const H = 3_600_000;
const local = (month: number, day: number, hour: number, minute: number) =>
  new Date(2026, month, day, hour, minute).getTime() / 1000;
const listingOf = (refs: string[], over: Partial<KanbanListing> = {}): KanbanListing => ({
  refs,
  modified: new Map(),
  partial: false,
  reasons: [],
  omitted: 0,
  ...over,
});
const groups = (
  entries: VaultMetadataItem[],
  refs = entries.map((e) => e.ref),
  over: Partial<KanbanListing> = {},
) => kanbanLanes(listingOf(refs, over), new Map(entries.map((e) => [e.ref, e])), NOW);
const group = (g: ReturnType<typeof kanbanLanes>, id: string) => g.find((x) => x.id === id);
const envelope = { entries: [], partial: false, partial_reasons: [] };

describe("kanbanListing", () => {
  it("keeps only notes directly in kanban/", () => {
    const body = {
      ...envelope,
      entries: ["kanban/a.md", "kanban/sub/b.md", "Kanban/c.md", "cards/d.md", "kanbanx/f.md"].map(
        (ref) => ({ ref }),
      ),
    };
    expect(kanbanListing(body)).toEqual({
      refs: ["kanban/a.md"],
      modified: new Map(),
      partial: false,
      reasons: [],
      omitted: 0,
    });
  });

  it("keeps a file time, skips a missing one and refuses a bad one", () => {
    const body = {
      ...envelope,
      entries: [
        { ref: "kanban/a.md", modified: 1700000000.5 },
        { ref: "kanban/b.md" },
        { ref: "kanban/c.md", modified: undefined },
        { ref: "cards/x.md", modified: "soon" },
      ],
    };
    const listing = kanbanListing(body);
    expect(listing.refs).toEqual(["kanban/a.md", "kanban/b.md", "kanban/c.md"]);
    expect([...listing.modified]).toEqual([["kanban/a.md", 1700000000.5]]);
    for (const modified of ["1", null, Number.NaN, Number.POSITIVE_INFINITY])
      expect(() =>
        kanbanListing({
          ...envelope,
          entries: [{ ref: "kanban/a.md", modified }],
        }),
      ).toThrow("invalid_response");
  });

  it("accepts selected rows without bytes or modified and ignores off-folder modified", () => {
    expect(
      kanbanListing({
        ...envelope,
        entries: [
          { ref: "kanban/no-bytes.md", modified: 1700000000 },
          { ref: "kanban/no-time.md", bytes: 12 },
          { ref: "other/file.md", modified: "not a time" },
        ],
      }),
    ).toEqual({
      refs: ["kanban/no-bytes.md", "kanban/no-time.md"],
      modified: new Map([["kanban/no-bytes.md", 1700000000]]),
      partial: false,
      reasons: [],
      omitted: 0,
    });
  });

  it("rejects a nonobject row anywhere in the scan", () => {
    expect(() => kanbanListing({ ...envelope, entries: [{ ref: "other/file.md" }, null] })).toThrow(
      "invalid_response",
    );
  });

  it("preserves the legacy tolerance for bytes and dot-named direct refs", () => {
    expect(
      kanbanListing({
        ...envelope,
        entries: [{ ref: "kanban/a.md", bytes: "bad" }, { ref: "kanban/." }, { ref: "kanban/.." }],
      }).refs,
    ).toEqual(["kanban/a.md", "kanban/.", "kanban/.."]);
  });

  it("refuses a malformed envelope", () => {
    const bad = [
      { entries: {} },
      { partial: "no" },
      { partial_reasons: [1] },
      { partial_reasons: "x" },
      { omitted: -1 },
      { omitted: 1.5 },
      { omitted: "1" },
      { entries: [{ ref: "kanban/a.md" }, { ref: "kanban/a.md" }] },
    ];
    for (const over of bad)
      expect(() => kanbanListing({ ...envelope, ...over })).toThrow("invalid_response");
  });
});

describe("kanbanReadRefs", () => {
  it("caps at 128 and skips refused names", () => {
    const refs = Array.from({ length: 130 }, (_, i) => `kanban/n${i}.md`);
    refs.splice(3, 0, "kanban/bad\u0085.md");
    expect(refs).toHaveLength(131);
    const read = kanbanReadRefs(refs);
    expect(read).toHaveLength(128);
    expect(read).not.toContain("kanban/bad\u0085.md");
    expect(read[127]).toBe("kanban/n127.md");
  });
});

describe("kanbanLanes", () => {
  it("maps the five statuses, blocked before review", () => {
    const g = groups([
      item("kanban/r.md", {}, { status: "review", tags: ["owner/ann"] }),
      item("kanban/b.md", {}, { status: "blocked" }),
      item("kanban/t.md", {}, { status: "todo" }),
      item("kanban/w.md", {}, { status: "working" }),
      item("kanban/d.md", {}, { status: "done" }),
    ]);
    expect(group(g, "blocked")?.cards.map((c) => [c.ref, c.owners])).toEqual([["kanban/b.md", []]]);
    expect(group(g, "review")?.cards.map((c) => [c.ref, c.owners])).toEqual([
      ["kanban/r.md", ["ann"]],
    ]);
    expect(group(g, "todo")?.cards[0]?.owners).toEqual([]);
    expect(group(g, "working")?.cards).toHaveLength(1);
    expect(group(g, "done")?.cards).toHaveLength(1);
  });

  it("Other", () => {
    const g = groups([
      item("kanban/a.md", {}, { frontmatter_state: "absent", state: "absent" }),
      item("kanban/b.md", {}, { status: null }),
      item("kanban/c.md", {}, { status: "Todo" }),
      item("kanban/d.md", {}, { status: "in-progress" }),
    ]);
    expect(group(g, "other")?.cards.map((c) => c.status)).toEqual([
      null,
      null,
      "Todo",
      "in-progress",
    ]);
    expect(group(g, "unread")).toBeUndefined();
  });

  it("Couldn't read", () => {
    const g = groups(
      [
        item(
          "kanban/u.md",
          { state: "unsupported" },
          {
            frontmatter_state: "unsupported",
            heading_state: "unsupported",
            state: "unsupported",
            tags: null,
          },
        ),
        item(
          "kanban/t.md",
          { state: "truncated" },
          {
            frontmatter_state: "truncated",
            heading_state: "truncated",
            state: "truncated",
            tags: null,
          },
        ),
        item("kanban/c.md", { state: "changed", reason: "changed" }, null),
        item("kanban/x.md", { state: "unreadable", reason: "read_failed" }, null),
        item("kanban/k.md", { state: "unknown", reason: "deadline" }, null),
        item("kanban/o.md", { state: "ready" }, null),
      ],
      [
        "kanban/u.md",
        "kanban/t.md",
        "kanban/c.md",
        "kanban/x.md",
        "kanban/k.md",
        "kanban/o.md",
        "kanban/m.md",
        "kanban/bad\u0085.md",
      ],
    );
    expect(group(g, "unread")?.cards.map((c) => c.unread)).toEqual([
      { code: "unsupported", reason: null },
      { code: "truncated", reason: null },
      { code: "changed", reason: null },
      { code: "unreadable", reason: "read_failed" },
      { code: "stopped", reason: "deadline" },
      { code: "retry", reason: null },
      { code: "retry", reason: null },
      { code: "name", reason: null },
    ]);
  });

  it("reports cards past the read cap", () => {
    const refs = Array.from({ length: 129 }, (_, i) => `kanban/n${i}.md`);
    const g = kanbanLanes(listingOf(refs), new Map(), NOW);
    expect(group(g, "unread")?.cards[128]?.unread).toEqual({
      code: "cap",
      reason: null,
    });
    expect(group(g, "unread")?.cards[0]?.unread).toEqual({
      code: "retry",
      reason: null,
    });
  });

  it("heading truncation keeps a known status", () => {
    const g = groups([
      item(
        "kanban/a.md",
        { state: "truncated" },
        { heading_state: "truncated", state: "truncated", status: "done" },
      ),
    ]);
    expect(group(g, "done")?.cards).toHaveLength(1);
    expect(group(g, "unread")).toBeUndefined();
  });

  it("reads owners in tag order", () => {
    const g = groups([
      item(
        "kanban/a.md",
        {},
        {
          tags: ["owner/research", "project/x", "owner/", "Owner/ops"],
          status: "todo",
        },
      ),
      item("kanban/b.md", {}, { tags: ["owner/a", "owner/b", "owner/a"], status: "todo" }),
    ]);
    expect(group(g, "todo")?.cards.map((c) => c.owners)).toEqual([["research"], ["a", "b", "a"]]);
  });

  it("titles", () => {
    const g = groups([
      item("kanban/a.md", {}, { display_title: "Nice", title_source: "title", status: "todo" }),
      item("kanban/stem.md", {}, { status: "todo" }),
      item("kanban/README.md", {}, { status: "todo" }),
      item("kanban/sub/INDEX.markdown", {}, { status: "todo" }),
    ]);
    expect(group(g, "todo")?.cards.map((c) => c.title)).toEqual([
      "Nice",
      "stem",
      "kanban / README.md",
      "sub / INDEX.markdown",
    ]);
  });

  it("lane presence", () => {
    expect(kanbanLanes(listingOf([]), new Map(), NOW).map((g) => g.id)).toEqual([
      "todo",
      "working",
      "blocked",
      "review",
      "done",
    ]);
    const g = groups([
      item("kanban/a.md", {}, { status: "x" }),
      item("kanban/b.md", { state: "changed" }, null),
    ]);
    expect(g.map((x) => x.id)).toEqual([
      "todo",
      "working",
      "blocked",
      "review",
      "done",
      "other",
      "unread",
    ]);
  });

  it("adds a Cancelled lane after Done, before Other, only while it holds a card", () => {
    const g = groups([
      item("kanban/c.md", {}, { status: "cancelled" }),
      item("kanban/d.md", {}, { status: "done" }),
      item("kanban/o.md", {}, { status: "weird" }),
    ]);
    expect(g.map((x) => x.id)).toEqual([
      "todo",
      "working",
      "blocked",
      "review",
      "done",
      "cancelled",
      "other",
    ]);
    expect(group(g, "cancelled")?.cards.map((c) => c.ref)).toEqual(["kanban/c.md"]);
  });
});

describe("card age and stale", () => {
  const card = (status: string | null, modified?: number) => {
    const g = groups([item("kanban/a.md", {}, { status })], ["kanban/a.md"], {
      modified: new Map(modified === undefined ? [] : [["kanban/a.md", modified]]),
    });
    return g.flatMap((l) => l.cards)[0];
  };
  const ago = (ms: number) => (NOW - ms) / 1000;

  it("reads a file time on the next local day as 0 days", () => {
    expect(card("todo", new Date(2026, 10, 10, 9).getTime() / 1000)?.ageDays).toBe(0);
  });

  it("counts local calendar days", () => {
    expect(card("todo", local(10, 9, 0, 30))?.ageDays).toBe(0);
    expect(card("todo", local(10, 8, 23, 0))?.ageDays).toBe(1);
    expect(card("todo", local(10, 8, 0, 30))?.ageDays).toBe(1);
    expect(card("todo", new Date(2026, 10, 6, 12).getTime() / 1000)?.ageDays).toBe(3);
    expect(card("todo", ago(-H))?.ageDays).toBe(0);
    expect(card("todo")?.ageDays).toBeNull();
  });

  it("marks working after 24 h and todo after 72 h of elapsed time", () => {
    expect(card("working", ago(24 * H))?.stale).toBe(true);
    expect(card("working", ago(24 * H - 60_000))?.stale).toBe(false);
    expect(card("todo", ago(72 * H))?.stale).toBe(true);
    expect(card("todo", ago(72 * H - 60_000))?.stale).toBe(false);
  });

  it("does not mark by calendar day, other statuses or a missing time", () => {
    const c = card("working", local(10, 8, 23, 0));
    expect(c?.ageDays).toBe(1);
    expect(c?.stale).toBe(false);
    expect(card("done", ago(30 * 24 * H))?.stale).toBe(false);
    expect(card("cancelled", ago(30 * 24 * H))?.stale).toBe(false);
    expect(card("Working", ago(30 * 24 * H))?.stale).toBe(false);
    expect(card("working")?.stale).toBe(false);
  });

  it("ages unread cards too", () => {
    const g = kanbanLanes(
      listingOf(["kanban/a.md"], {
        modified: new Map([["kanban/a.md", ago(2 * 24 * H)]]),
      }),
      new Map(),
      NOW,
    );
    expect(g.find((l) => l.id === "unread")?.cards[0]?.ageDays).toBe(2);
  });
});

describe("kanbanAttention", () => {
  const entries = [
    item("kanban/r.md", {}, { status: "review" }),
    item("kanban/b1.md", {}, { status: "blocked" }),
    item("kanban/b2.md", {}, { status: "blocked" }),
  ];
  const attention = (over: Partial<KanbanListing> = {}, more: VaultMetadataItem[] = []) => {
    const all = [...entries, ...more];
    const listing = listingOf(
      all.map((e) => e.ref),
      over,
    );
    const lanes = kanbanLanes(listing, new Map(all.map((e) => [e.ref, e])), NOW);
    return kanbanAttention(listing, lanes);
  };

  it("counts review and blocked on a complete read", () => {
    expect(attention()).toEqual({ review: 1, blocked: 2 });
  });

  it("is null on a partial, omitted, unread or oversized read", () => {
    expect(attention({ partial: true })).toBeNull();
    expect(attention({ omitted: 1 })).toBeNull();
    expect(attention({}, [item("kanban/c.md", { state: "changed" }, null)])).toBeNull();
    const refs = Array.from({ length: 129 }, (_, i) => `kanban/n${i}.md`);
    const listing = listingOf(refs);
    const items = new Map(refs.map((r) => [r, item(r, {}, { status: "todo" })]));
    expect(kanbanAttention(listing, kanbanLanes(listing, items, NOW))).toBeNull();
  });
});

describe("kanbanNeedsYou", () => {
  it("combines blocked and review, oldest change first, undated last and stable", () => {
    const entries = [
      item("kanban/late.md", {}, { status: "blocked" }),
      item("kanban/early.md", {}, { status: "review" }),
      item("kanban/mid.md", {}, { status: "blocked" }),
      item("kanban/no-time-a.md", {}, { status: "review" }),
      item("kanban/no-time-b.md", {}, { status: "blocked" }),
      item("kanban/t.md", {}, { status: "todo" }),
      item("kanban/d.md", {}, { status: "done" }),
    ];
    const listing = listingOf(
      entries.map((e) => e.ref),
      {
        modified: new Map([
          ["kanban/late.md", local(10, 9, 9, 0)],
          ["kanban/early.md", local(10, 1, 9, 0)],
          ["kanban/mid.md", local(10, 5, 9, 0)],
        ]),
      },
    );
    const lanes = kanbanLanes(listing, new Map(entries.map((e) => [e.ref, e])), NOW);
    expect(kanbanNeedsYou(lanes, listing).map((c) => c.ref)).toEqual([
      "kanban/early.md",
      "kanban/mid.md",
      "kanban/late.md",
      "kanban/no-time-b.md",
      "kanban/no-time-a.md",
    ]);
  });
});

describe("kanbanBodyRefs", () => {
  it("orders needs-you first, then working, then todo", () => {
    const entries = [
      item("kanban/b.md", {}, { status: "blocked" }),
      item("kanban/r.md", {}, { status: "review" }),
      item("kanban/w1.md", {}, { status: "working" }),
      item("kanban/w2.md", {}, { status: "working" }),
      item("kanban/t1.md", {}, { status: "todo" }),
      item("kanban/t2.md", {}, { status: "todo" }),
      item("kanban/d.md", {}, { status: "done" }),
      item("kanban/c.md", {}, { status: "cancelled" }),
      item("kanban/o.md", {}, { status: "weird" }),
    ];
    const listing = listingOf(entries.map((e) => e.ref));
    const lanes = kanbanLanes(listing, new Map(entries.map((e) => [e.ref, e])), NOW);
    expect(kanbanBodyRefs(lanes, listing)).toEqual([
      "kanban/b.md",
      "kanban/r.md",
      "kanban/w1.md",
      "kanban/w2.md",
      "kanban/t1.md",
      "kanban/t2.md",
      "kanban/d.md",
    ]);
  });

  it(`caps at ${KANBAN_BODY_CAP}, keeping priority order`, () => {
    const todoRefs = Array.from({ length: KANBAN_BODY_CAP + 2 }, (_, i) => `kanban/t${i}.md`);
    const entries = todoRefs.map((ref) => item(ref, {}, { status: "todo" }));
    const listing = listingOf(todoRefs);
    const lanes = kanbanLanes(listing, new Map(entries.map((e) => [e.ref, e])), NOW);
    const refs = kanbanBodyRefs(lanes, listing);
    expect(refs).toHaveLength(KANBAN_BODY_CAP);
    expect(refs).toEqual(todoRefs.slice(0, KANBAN_BODY_CAP));
  });
});

describe("wakeTarget", () => {
  it("wakes the first owner whose seat has a Bot, skipping seats with none", () => {
    const writer = bot("w", "p-writer", "Writer");
    expect(wakeTarget(["research", "writer"], [writer], "w1")).toEqual({
      bot: writer,
      name: "Writer",
    });
  });

  it("falls back to the card's first owner's seat when no owner has a Bot", () => {
    expect(wakeTarget(["research", "writer"], [], "w1")).toEqual({
      seat: "research",
    });
  });

  it("falls back to the first owner even when it names no known seat", () => {
    expect(wakeTarget(["editor", "research"], [], "w1")).toEqual({
      seat: "editor",
    });
  });

  it("ignores a Bot claiming that seat in another workspace", () => {
    const away = bot("a", "p-research", "Research", "w2");
    expect(wakeTarget(["research"], [away], "w1")).toEqual({
      seat: "research",
    });
  });

  it("is null for a card with no owners", () => {
    expect(wakeTarget([], [bot("w", "p", "Writer")], "w1")).toBeNull();
  });
});

describe("card project", () => {
  const cardOf = (tags: string[], status = "todo") =>
    group(groups([item("kanban/a.md", {}, { tags, status })]), status)?.cards[0];

  it("is the slug of exactly one project/ tag", () => {
    expect(cardOf(["owner/engineer", "project/viki-agent"])?.project).toBe("viki-agent");
  });

  it("counts a repeated tag once", () => {
    const card = cardOf(["project/x", "project/x"]);
    expect(card?.project).toBe("x");
    expect(card?.severalProjects).toBeUndefined();
  });

  it("is absent with no project/ tag, and an empty slug or another spelling is no tag", () => {
    for (const tags of [[], ["owner/engineer"], ["project/"], ["Project/x"], ["projects/x"]]) {
      const card = cardOf(tags);
      expect(card).toBeDefined();
      expect(card && "project" in card).toBe(false);
      expect(card?.severalProjects).toBeUndefined();
    }
  });

  it("is absent with several project/ tags, which the card marks", () => {
    const card = cardOf(["project/a", "project/b"]);
    expect(card && "project" in card).toBe(false);
    expect(card?.severalProjects).toBe(true);
  });

  it("is absent on a card that could not be read", () => {
    const g = groups([item("kanban/a.md", { state: "unreadable", reason: "read_failed" }, null)]);
    const card = group(g, "unread")?.cards[0];
    expect(card && "project" in card).toBe(false);
  });
});

describe("startTarget", () => {
  const engineer = (slug: string | null | undefined, ws = "w1") =>
    ({
      ...bot("e1", "p-engineer", "Engineer", ws),
      ...(slug === undefined
        ? {}
        : {
            code_folder: {
              workspace_id: ws,
              name: "Repo",
              ...(slug === null ? {} : { slug }),
            },
          }),
    }) as BotRow;
  const todo = (over: Partial<KanbanCard> = {}): KanbanCard => ({
    ...bareCard("todo"),
    owners: ["engineer"],
    project: "viki",
    ...over,
  });

  it("starts with the owner Bot when its folder is the card's project", () => {
    const owner = engineer("viki");
    expect(startTarget(todo(), [owner], "w1")).toEqual({
      kind: "start",
      botId: "e1",
      bot: owner,
    });
  });

  it("starts a working card too (Resume of a stopped code card)", () => {
    expect(startTarget(todo({ status: "working" }), [engineer("viki")], "w1")).toMatchObject({
      kind: "start",
      botId: "e1",
    });
  });

  it("is null for a card that is not todo or working", () => {
    for (const status of ["review", "blocked", "done", "cancelled", null]) {
      expect(startTarget(todo({ status }), [engineer("viki")], "w1")).toBeNull();
    }
  });

  it("starts a card with no project tag with its owner Bot, any seat", () => {
    const { project: _drop, ...bare } = todo();
    const owner = engineer(undefined);
    expect(startTarget(bare, [owner], "w1")).toEqual({ kind: "start", botId: "e1", bot: owner });
    expect(startTarget(bare, [], "w1")).toEqual({ kind: "refused", reason: "no_owner" });
  });

  it("refuses several_projects before looking at an owner", () => {
    const { project: _drop, ...bare } = todo();
    expect(startTarget({ ...bare, severalProjects: true }, [], "w1")).toEqual({
      kind: "refused",
      reason: "several_projects",
    });
  });

  it("refuses no_owner for a card with no owner, or an owner seat nobody works", () => {
    expect(startTarget(todo({ owners: [] }), [engineer("viki")], "w1")).toEqual({
      kind: "refused",
      reason: "no_owner",
    });
    expect(startTarget(todo(), [], "w1")).toEqual({
      kind: "refused",
      reason: "no_owner",
    });
    expect(startTarget(todo(), [engineer("viki", "w2")], "w1")).toEqual({
      kind: "refused",
      reason: "no_owner",
    });
  });

  it("starts with the owner Bot whatever folder it has, or none", () => {
    for (const slug of ["other", null, undefined]) {
      const owner = engineer(slug);
      expect(startTarget(todo(), [owner], "w1")).toEqual({
        kind: "start",
        botId: "e1",
        bot: owner,
      });
    }
    const noFolder = { ...engineer("viki"), code_folder: null } as BotRow;
    expect(startTarget(todo(), [noFolder], "w1")).toMatchObject({ kind: "start" });
  });

  it("goes only to the owner Bot, not to another Bot of the vault", () => {
    const other = bot("d1", "p-desk", "Desk");
    expect(startTarget(todo(), [other, engineer(undefined)], "w1")).toMatchObject({
      kind: "start",
      botId: "e1",
    });
  });
});

describe("cardRuns", () => {
  it("keeps only this workspace's Bots, newest started_at per ref", () => {
    const early = bot("a", "pa", "Engineer", "w1", [
      run("kanban/x.md", { started_at: "2026-11-17T08:00:00.000Z" }),
    ]);
    const late = bot("b", "pb", "Research", "w1", [
      run("kanban/x.md", { started_at: "2026-11-17T09:00:00.000Z" }),
      run("kanban/y.md", { started_at: "2026-11-17T09:00:00.000Z" }),
    ]);
    const away = bot("c", "pc", "Writer", "w2", [run("kanban/z.md")]);
    const runs = cardRuns([early, late, away], "w1");
    expect([...runs.keys()].sort()).toEqual(["kanban/x.md", "kanban/y.md"]);
    expect(runs.get("kanban/x.md")?.bot).toBe(late);
    expect(runs.get("kanban/y.md")?.bot).toBe(late);
  });

  it("keeps the live run over a newer ended one", () => {
    const again = bot("a", "pa", "Engineer", "w1", [
      run("kanban/x.md", { started_at: "2026-11-17T08:00:00.000Z", state: "live" }),
    ]);
    const ended = bot("b", "pb", "Research", "w1", [
      run("kanban/x.md", { started_at: "2026-11-17T09:00:00.000Z", state: "ended" }),
    ]);
    expect(cardRuns([again, ended], "w1").get("kanban/x.md")?.bot).toBe(again);
    expect(cardRuns([ended, again], "w1").get("kanban/x.md")?.bot).toBe(again);
  });

  it("treats a missing card_runs key as no runs, without throwing", () => {
    const none = bot("a", "pa", "Engineer", "w1");
    expect(cardRuns([none], "w1")).toEqual(new Map());
  });
});

describe("runStopped", () => {
  const ENDED_MS = Date.UTC(2026, 10, 17, 10, 0, 0);
  const ENDED_AT = new Date(ENDED_MS).toISOString();
  const ENDED_S = ENDED_MS / 1000;
  const endedView = (over: Partial<BotCardRun> = {}): CardRunView => ({
    bot: bot("a", "pa", "Engineer"),
    run: run("kanban/x.md", { ended_at: ENDED_AT, state: "ended", ...over }),
  });

  it("is true for an ended run on a todo or working card read no later than the end", () => {
    expect(runStopped(bareCard("todo"), endedView(), ENDED_S - 60)).toBe(true);
    expect(runStopped(bareCard("working"), endedView(), ENDED_S - 60)).toBe(true);
  });

  it("is true at the exact boundary: modified equals ended_at", () => {
    expect(runStopped(bareCard("todo"), endedView(), ENDED_S)).toBe(true);
  });

  it("is false once the listing's own read is newer than the run's end", () => {
    expect(runStopped(bareCard("todo"), endedView(), ENDED_S + 60)).toBe(false);
  });

  it("is false with no known modified time", () => {
    expect(runStopped(bareCard("todo"), endedView(), undefined)).toBe(false);
  });

  it("is false for a live run", () => {
    const live = endedView({ state: "live", ended_at: null });
    expect(runStopped(bareCard("todo"), live, ENDED_S - 60)).toBe(false);
  });

  it("is false for any status other than exactly todo or working", () => {
    for (const status of ["blocked", "review", "done", "cancelled", "Todo", null]) {
      expect(runStopped(bareCard(status), endedView(), ENDED_S - 60)).toBe(false);
    }
  });

  describe("with the card's read", () => {
    const read = (source: string): CardRead => ({
      source,
      sha256: "a".repeat(64),
      body: { what: null, now: null, needs: null, done: null, verdict: null },
    });
    const HANDED = "## Handoff\n- 2026-12-10 · writer · todo · this card · next part · none\n";
    const WAITING = '---\nwaits: "[[Write the brief]]"\n---\n';
    const PLAIN = "## Handoff\n- 2026-12-10 · engineer · working · this card · stuck · none\n";

    it("is false for a todo card handed on or waiting", () => {
      expect(runStopped(bareCard("todo"), endedView(), ENDED_S - 60, read(HANDED))).toBe(false);
      expect(runStopped(bareCard("todo"), endedView(), ENDED_S - 60, read(WAITING))).toBe(false);
    });

    it("is false for a todo card whose waits line can't be read", () => {
      const UNREADABLE = "---\nwaits: Part A and Part B\n---\n";
      expect(runStopped(bareCard("todo"), endedView(), ENDED_S - 60, read(UNREADABLE))).toBe(false);
    });

    it("stays true for a todo card with neither, or with no read", () => {
      expect(runStopped(bareCard("todo"), endedView(), ENDED_S - 60, read(PLAIN))).toBe(true);
      expect(runStopped(bareCard("todo"), endedView(), ENDED_S - 60, null)).toBe(true);
    });

    it("leaves a working card with a marker stopped", () => {
      expect(runStopped(bareCard("working"), endedView(), ENDED_S - 60, read(HANDED))).toBe(true);
    });
  });
});

describe("cardStopped", () => {
  const ENDED_MS = Date.UTC(2026, 10, 17, 10, 0, 0);
  const ENDED_S = ENDED_MS / 1000;
  const START_SESSION = "11111111-1111-4111-8111-111111111111";
  const RETRY_SESSION = "22222222-2222-4222-8222-222222222222";
  const KEYS: StartKeys = { start: START_SESSION, retry: RETRY_SESSION };
  const wView = (over: Partial<BotCardRun> = {}): CardRunView => ({
    bot: bot("a", "pa", "Engineer"),
    run: run("kanban/x.md", { ended_at: new Date(ENDED_MS).toISOString(), ...over }),
  });
  const read = (source: string): CardRead => ({
    source,
    sha256: "a".repeat(64),
    body: { what: null, now: null, needs: null, done: null, verdict: null },
  });
  const HANDED = "## Handoff\n- 2026-12-10 · writer · todo · this card · next part · none\n";
  const WAITING = '---\nwaits: "[[Write the brief]]"\n---\n';

  it("row 1: a live run on the card is never stopped", () => {
    expect(cardStopped(bareCard("working"), wView(), true, ENDED_S - 60, null, KEYS)).toBe(false);
  });

  it("row 2: no W, a live W or a modified time that is unknown or later than W's end is not stopped", () => {
    const live = wView({ state: "live", ended_at: null });
    expect(cardStopped(bareCard("working"), null, false, ENDED_S - 60, null, KEYS)).toBe(false);
    expect(cardStopped(bareCard("working"), live, false, ENDED_S - 60, null, KEYS)).toBe(false);
    expect(cardStopped(bareCard("working"), wView(), false, undefined, null, KEYS)).toBe(false);
    expect(cardStopped(bareCard("working"), wView(), false, ENDED_S + 1, null, KEYS)).toBe(false);
    expect(cardStopped(bareCard("working"), wView(), false, ENDED_S, null, KEYS)).toBe(true);
  });

  it("row 3: a working card, or a todo card with no marker, is stopped", () => {
    expect(cardStopped(bareCard("working"), wView(), false, ENDED_S, read(HANDED), KEYS)).toBe(
      true,
    );
    expect(cardStopped(bareCard("todo"), wView(), false, ENDED_S, null, KEYS)).toBe(true);
    expect(cardStopped(bareCard("todo"), wView(), false, ENDED_S, read("plain\n"), KEYS)).toBe(
      true,
    );
  });

  it("row 3 and 4: a handed card is stopped only when W is the start or retry keyed session", () => {
    const handed = read(HANDED);
    const at = (session_id: string, keys: StartKeys | null) =>
      cardStopped(bareCard("todo"), wView({ session_id }), false, ENDED_S, handed, keys);
    expect(at(START_SESSION, KEYS)).toBe(true);
    expect(at(RETRY_SESSION, KEYS)).toBe(true);
    expect(at("33333333-3333-4333-8333-333333333333", KEYS)).toBe(false);
    expect(cardStopped(bareCard("todo"), wView(), false, ENDED_S, handed, KEYS)).toBe(false);
  });

  it("row 3: keys not derived yet (null, or one still null) count as stopped", () => {
    const handed = read(HANDED);
    const other = wView({ session_id: "33333333-3333-4333-8333-333333333333" });
    expect(cardStopped(bareCard("todo"), other, false, ENDED_S, handed, null)).toBe(true);
    expect(
      cardStopped(bareCard("todo"), other, false, ENDED_S, handed, {
        start: START_SESSION,
        retry: null,
      }),
    ).toBe(true);
  });

  it("keeps T2's guard: a todo card with a waits line is not stopped", () => {
    expect(cardStopped(bareCard("todo"), wView(), false, ENDED_S, read(WAITING), KEYS)).toBe(false);
  });

  it("is false for any status other than todo or working", () => {
    expect(cardStopped(bareCard("review"), wView(), false, ENDED_S, null, KEYS)).toBe(false);
  });
});

describe("kanbanStopped and needsYouSet with a stop rule", () => {
  const engineer = bot("e", "pe", "Engineer");
  const endedS = (NOW - 2 * H) / 1000;
  const setup = () => {
    const entries = [
      item("kanban/a.md", {}, { status: "todo" }),
      item("kanban/b.md", {}, { status: "working" }),
      item("kanban/c.md", {}, { status: "todo" }),
    ];
    const listing = listingOf(
      entries.map((e) => e.ref),
      { modified: new Map(entries.map((e) => [e.ref, endedS - 60])) },
    );
    const lanes = kanbanLanes(listing, new Map(entries.map((e) => [e.ref, e])), NOW);
    return { listing, lanes };
  };
  const endedRun = (ref: string): [string, CardRunView] => [
    ref,
    { bot: engineer, run: run(ref, { ended_at: new Date(NOW - 2 * H).toISOString() }) },
  ];
  const refs = (cards: KanbanCard[]) => cards.map((c) => c.ref);

  it("takes the rule's stopped refs, less the away ones, and none whose newest run is live", () => {
    const { listing, lanes } = setup();
    const runs = new Map<string, CardRunView>([
      endedRun("kanban/a.md"),
      endedRun("kanban/b.md"),
      [
        "kanban/c.md",
        { bot: engineer, run: run("kanban/c.md", { state: "live", ended_at: null }) },
      ],
    ]);
    const rule: StopRule = {
      stopped: new Set(["kanban/a.md", "kanban/b.md", "kanban/c.md"]),
      away: new Set(["kanban/b.md"]),
    };
    expect(refs(kanbanStopped(lanes, listing, runs, undefined, rule))).toEqual(["kanban/a.md"]);
    expect(
      refs(needsYouSet(lanes, listing, runs, undefined, undefined, undefined, rule).stopped),
    ).toEqual(["kanban/a.md"]);
  });

  it("ignores today's run test when a rule is given, and uses it when none is", () => {
    const { listing, lanes } = setup();
    const runs = new Map<string, CardRunView>([endedRun("kanban/a.md")]);
    const none: StopRule = { stopped: new Set(), away: new Set() };
    expect(kanbanStopped(lanes, listing, runs, undefined, none)).toEqual([]);
    expect(refs(kanbanStopped(lanes, listing, runs))).toEqual(["kanban/a.md"]);
  });
});

describe("kanbanStopped", () => {
  const engineer = bot("e", "pe", "Engineer");
  const endedAt = (hoursBeforeNow: number) => new Date(NOW - hoursBeforeNow * H).toISOString();
  const endedS = (hoursBeforeNow: number) => (NOW - hoursBeforeNow * H) / 1000;

  it("collects stopped cards from the todo and working lanes only, oldest ended_at first", () => {
    const entries = [
      item("kanban/a.md", {}, { status: "working" }),
      item("kanban/b.md", {}, { status: "todo" }),
      item("kanban/blocked.md", {}, { status: "blocked" }),
    ];
    const listing = listingOf(
      entries.map((e) => e.ref),
      {
        modified: new Map([
          ["kanban/a.md", endedS(5) - 60],
          ["kanban/b.md", endedS(1) - 60],
          ["kanban/blocked.md", endedS(5) - 60],
        ]),
      },
    );
    const lanes = kanbanLanes(listing, new Map(entries.map((e) => [e.ref, e])), NOW);
    const runs = new Map<string, CardRunView>([
      ["kanban/a.md", { bot: engineer, run: run("kanban/a.md", { ended_at: endedAt(5) }) }],
      ["kanban/b.md", { bot: engineer, run: run("kanban/b.md", { ended_at: endedAt(1) }) }],
      [
        "kanban/blocked.md",
        {
          bot: engineer,
          run: run("kanban/blocked.md", { ended_at: endedAt(5) }),
        },
      ],
    ]);
    // "a" ended longest ago (5h) so sorts before "b" (1h); "blocked" is excluded by lane alone.
    expect(kanbanStopped(lanes, listing, runs).map((c) => c.ref)).toEqual([
      "kanban/a.md",
      "kanban/b.md",
    ]);
  });

  it("excludes a card with no run, a live run, or a read newer than the run's end", () => {
    const entries = [
      item("kanban/no-run.md", {}, { status: "todo" }),
      item("kanban/live.md", {}, { status: "todo" }),
      item("kanban/fresh.md", {}, { status: "todo" }),
    ];
    const listing = listingOf(
      entries.map((e) => e.ref),
      {
        modified: new Map([
          ["kanban/live.md", endedS(2) - 60],
          ["kanban/fresh.md", endedS(2) + 3600],
        ]),
      },
    );
    const lanes = kanbanLanes(listing, new Map(entries.map((e) => [e.ref, e])), NOW);
    const runs = new Map<string, CardRunView>([
      [
        "kanban/live.md",
        {
          bot: engineer,
          run: run("kanban/live.md", { state: "live", ended_at: null }),
        },
      ],
      [
        "kanban/fresh.md",
        {
          bot: engineer,
          run: run("kanban/fresh.md", { ended_at: endedAt(2) }),
        },
      ],
    ]);
    expect(kanbanStopped(lanes, listing, runs)).toEqual([]);
  });
});

describe("needsYouSet", () => {
  const verifier = bot("c", "pc", "Verifier");
  const live = (ref: string, kind: BotCardRun["kind"]): [string, CardRunView] => [
    ref,
    { bot: verifier, run: run(ref, { kind, state: "live", ended_at: null }) },
  ];
  const lanesOf = (statuses: Record<string, string>, over: Partial<KanbanListing> = {}) => {
    const entries = Object.entries(statuses).map(([ref, status]) => item(ref, {}, { status }));
    const listing = listingOf(
      entries.map((e) => e.ref),
      over,
    );
    return {
      listing,
      lanes: kanbanLanes(listing, new Map(entries.map((e) => [e.ref, e])), NOW),
    };
  };
  const refs = (cards: KanbanCard[]) => cards.map((c) => c.ref);

  it("keeps the 49th review and done card eligible for a proof read", () => {
    const cards = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`kanban/review${i}.md`, "review"]),
    );
    cards["kanban/last.md"] = "done";
    const { listing, lanes } = lanesOf(cards);
    const refs = kanbanBodyRefs(lanes, listing);
    expect(refs).toContain("kanban/last.md");
    expect(refs).toHaveLength(51);
  });

  it("surfaces a held verdict at 24 hours and waits for a working Chief unless permission is pending", () => {
    const ref = "kanban/check.md";
    const blocked = "kanban/question.md";
    const { listing, lanes } = lanesOf({ [ref]: "review", [blocked]: "blocked" });
    const key = "a".repeat(64);
    const chief: CardRunView = {
      bot: bot("i", "pi", "Chief"),
      run: run(blocked, {
        state: "live",
        ended_at: null,
        session_id: "chief",
        auto_kind: "chief",
      }),
    };
    const held: CardRunView = {
      bot: verifier,
      run: run(ref, {
        kind: "check",
        verdict: "PROVEN",
        review_key: key,
        proof_key: key,
        check_context: key,
        head_oid: "d".repeat(40),
        landing: "dependency",
        landing_at: new Date(NOW).toISOString(),
      }),
    };
    const bodies = new Map<string, CardRead>([
      [
        ref,
        {
          source: "test",
          sha256: key,
          proofKey: key,
          checkContext: key,
          reviewKey: key,
          body: { what: null, now: null, needs: null, done: null, verdict: "PROVEN" },
        },
      ],
    ]);
    const runs = new Map([
      [ref, held],
      [blocked, chief],
    ]);
    const early = needsYouSet(
      lanes,
      listing,
      runs,
      undefined,
      new Set(["chief"]),
      bodies,
      undefined,
      NOW,
    );
    expect(early.cards).toEqual([]);
    expect(refs(early.held)).toEqual([ref]);
    expect(refs(early.asking)).toEqual([blocked]);
    const due = needsYouSet(
      lanes,
      listing,
      runs,
      undefined,
      undefined,
      bodies,
      undefined,
      NOW + 86_400_000,
    );
    expect(refs(due.cards)).toEqual([ref]);
    expect(refs(due.held)).toEqual([blocked]);
  });

  it("holds a review card whose newest run is a live check or a live fix", () => {
    const { listing, lanes } = lanesOf({
      "kanban/checked.md": "review",
      "kanban/fixed.md": "review",
      "kanban/plain.md": "review",
    });
    const runs = new Map([live("kanban/checked.md", "check"), live("kanban/fixed.md", "fix")]);
    const set = needsYouSet(lanes, listing, runs);
    expect(refs(set.cards)).toEqual(["kanban/plain.md"]);
    expect(refs(set.held)).toEqual(["kanban/checked.md", "kanban/fixed.md"]);
    expect(set.stopped).toEqual([]);
  });

  it("keeps a review card whose newest run is a kept verdict, a live task, or absent", () => {
    const { listing, lanes } = lanesOf({
      "kanban/ended.md": "review",
      "kanban/task.md": "review",
      "kanban/none.md": "review",
    });
    const runs = new Map<string, CardRunView>([
      ["kanban/ended.md", { bot: verifier, run: run("kanban/ended.md", { kind: "check" }) }],
      live("kanban/task.md", "task"),
    ]);
    const set = needsYouSet(lanes, listing, runs);
    expect(refs(set.cards).sort()).toEqual(["kanban/ended.md", "kanban/none.md", "kanban/task.md"]);
    expect(set.held).toEqual([]);
  });

  it("never holds a blocked card, even with a live check on it", () => {
    const { listing, lanes } = lanesOf({ "kanban/b.md": "blocked" });
    const set = needsYouSet(lanes, listing, new Map([live("kanban/b.md", "check")]));
    expect(refs(set.cards)).toEqual(["kanban/b.md"]);
    expect(set.held).toEqual([]);
  });

  it("puts stopped cards in stopped, counted with cards as the one number", () => {
    const endedAt = new Date(NOW - 2 * H).toISOString();
    const { listing, lanes } = lanesOf(
      { "kanban/s.md": "working", "kanban/r.md": "review" },
      { modified: new Map([["kanban/s.md", (NOW - 2 * H) / 1000 - 60]]) },
    );
    const runs = new Map<string, CardRunView>([
      ["kanban/s.md", { bot: verifier, run: run("kanban/s.md", { ended_at: endedAt }) }],
    ]);
    const set = needsYouSet(lanes, listing, runs);
    expect(refs(set.stopped)).toEqual(["kanban/s.md"]);
    expect(refs(set.cards)).toEqual(["kanban/r.md"]);
    expect(set.cards.length + set.stopped.length).toBe(2);
  });

  it("leaves a handed todo card out of stopped when the bodies are passed", () => {
    const endedAt = new Date(NOW - 2 * H).toISOString();
    const { listing, lanes } = lanesOf(
      { "kanban/h.md": "todo", "kanban/t.md": "todo" },
      {
        modified: new Map([
          ["kanban/h.md", (NOW - 2 * H) / 1000 - 60],
          ["kanban/t.md", (NOW - 2 * H) / 1000 - 60],
        ]),
      },
    );
    const runs = new Map<string, CardRunView>(
      ["kanban/h.md", "kanban/t.md"].map((ref) => [
        ref,
        { bot: verifier, run: run(ref, { ended_at: endedAt }) },
      ]),
    );
    const handed: CardRead = {
      source: "## Handoff\n- 2026-12-10 · writer · todo · this card · next · none\n",
      sha256: "a".repeat(64),
      body: { what: null, now: null, needs: null, done: null, verdict: null },
    };
    expect(refs(needsYouSet(lanes, listing, runs).stopped)).toEqual(["kanban/h.md", "kanban/t.md"]);
    const bodies = new Map([["kanban/h.md", handed]]);
    const set = needsYouSet(lanes, listing, runs, undefined, undefined, bodies);
    expect(refs(set.stopped)).toEqual(["kanban/t.md"]);
  });

  describe("asking", () => {
    const S1 = "11111111-1111-4111-8111-111111111111";
    const S2 = "22222222-2222-4222-8222-222222222222";
    const liveIn = (
      ref: string,
      session_id: string | undefined,
      kind: BotCardRun["kind"] = "task",
    ): [string, CardRunView] => [
      ref,
      {
        bot: verifier,
        run: run(ref, {
          kind,
          state: "live",
          ended_at: null,
          ...(session_id === undefined ? {} : { session_id }),
        }),
      },
    ];

    it("takes todo, working and review cards with a live run in an asking chat, once each", () => {
      const { listing, lanes } = lanesOf({
        "kanban/t.md": "todo",
        "kanban/w.md": "working",
        "kanban/r.md": "review",
        "kanban/plain.md": "review",
      });
      const runs = new Map([
        liveIn("kanban/t.md", S1),
        liveIn("kanban/w.md", S1),
        liveIn("kanban/r.md", S1),
      ]);
      const set = needsYouSet(lanes, listing, runs, undefined, new Set([S1]));
      expect(refs(set.asking)).toEqual(["kanban/t.md", "kanban/w.md", "kanban/r.md"]);
      expect(refs(set.cards)).toEqual(["kanban/plain.md"]);
      expect(set.cards.length + set.stopped.length + set.asking.length).toBe(4);
    });

    it("takes a review card out of held when its live check's chat asks", () => {
      const { listing, lanes } = lanesOf({ "kanban/r.md": "review" });
      const runs = new Map([liveIn("kanban/r.md", S1, "check")]);
      const set = needsYouSet(lanes, listing, runs, undefined, new Set([S1]));
      expect(refs(set.asking)).toEqual(["kanban/r.md"]);
      expect(set.held).toEqual([]);
      expect(set.cards).toEqual([]);
    });

    it("ignores an ended run, another chat, a run with no session_id and a blocked card", () => {
      const endedAt = new Date(NOW - 2 * H).toISOString();
      const { listing, lanes } = lanesOf(
        {
          "kanban/e.md": "working",
          "kanban/o.md": "working",
          "kanban/n.md": "todo",
          "kanban/b.md": "blocked",
        },
        { modified: new Map([["kanban/e.md", (NOW - 2 * H) / 1000 - 60]]) },
      );
      const runs = new Map<string, CardRunView>([
        [
          "kanban/e.md",
          {
            bot: verifier,
            run: run("kanban/e.md", { ended_at: endedAt, session_id: S1 }),
          },
        ],
        liveIn("kanban/o.md", S2),
        liveIn("kanban/n.md", undefined),
        liveIn("kanban/b.md", S1),
      ]);
      const set = needsYouSet(lanes, listing, runs, undefined, new Set([S1]));
      expect(set.asking).toEqual([]);
      expect(refs(set.stopped)).toEqual(["kanban/e.md"]);
      expect(refs(set.cards)).toEqual(["kanban/b.md"]);
    });

    it("is empty with no asking set", () => {
      const { listing, lanes } = lanesOf({ "kanban/t.md": "todo" });
      expect(needsYouSet(lanes, listing, new Map([liveIn("kanban/t.md", S1)])).asking).toEqual([]);
    });
  });

  it("orders by waitingSince when given, else by the listing's modified time", () => {
    const { listing, lanes } = lanesOf(
      { "kanban/a.md": "review", "kanban/b.md": "review" },
      {
        modified: new Map([
          ["kanban/a.md", 500],
          ["kanban/b.md", 100],
        ]),
      },
    );
    expect(refs(needsYouSet(lanes, listing, new Map()).cards)).toEqual([
      "kanban/b.md",
      "kanban/a.md",
    ]);
    const waiting = new Map([
      ["kanban/a.md", 10],
      ["kanban/b.md", 100],
    ]);
    expect(refs(needsYouSet(lanes, listing, new Map(), waiting).cards)).toEqual([
      "kanban/a.md",
      "kanban/b.md",
    ]);
  });
});
