import { describe, expect, it } from "vitest";
import type { BotRow } from "../../clients/messaging/botsApi";
import type { KanbanCard } from "../Kanban/kanbanCards";
import { cardStartGaps, engineerBot, projectHolders, vaultBots } from "./workSetup";

function bot(id: string, name: string, ws = "w1", folder?: string | null, folderWs = "p1"): BotRow {
  return {
    bot_id: id,
    profile_id: `p-${id}`,
    workspace_id: ws,
    profile: {
      revision: 1,
      archived: false,
      identity: { name, purpose: "", avatar_asset_id: null, accent: "slate", shape: "rounded" },
    },
    ...(folder === undefined
      ? {}
      : {
          code_folder:
            folder === null ? null : { workspace_id: folderWs, name: "Repo", slug: folder },
        }),
  } as BotRow;
}

function card(over: Partial<KanbanCard> = {}): KanbanCard {
  return {
    ref: "kanban/x.md",
    title: "t",
    owners: ["engineer"],
    status: "todo",
    ageDays: null,
    stale: false,
    unread: null,
    ...over,
  };
}

describe("vaultBots", () => {
  it("lists seats in team order, then others, and leaves out other vaults", () => {
    const writer = bot("w", "Writer", "w1", "viki");
    const chief = bot("c", "Chief");
    const odd = bot("o", "Odd");
    const away = bot("a", "Engineer", "w2");
    const rows = vaultBots([writer, odd, away, chief], "w1");
    expect(rows.map((r) => [r.bot.bot_id, r.seat])).toEqual([
      ["c", "chief"],
      ["w", "writer"],
      ["o", null],
    ]);
    expect(rows[1]?.project?.slug).toBe("viki");
    expect(rows[0]?.project).toBeNull();
  });
});

describe("projectHolders", () => {
  it("returns this vault's Bots granted that workspace id", () => {
    const a = bot("e", "Engineer", "w1", "viki", "p1");
    const b = bot("w", "Writer", "w1", "other", "p2");
    const c = bot("r", "Research", "w2", "viki", "p1");
    expect(projectHolders([a, b, c], "w1", "p1")).toEqual([a]);
    expect(projectHolders([a, b, c], "w1", "p9")).toEqual([]);
  });
});

describe("engineerBot", () => {
  it("finds the Engineer seat Bot of the vault or null", () => {
    const e = bot("e", "Engineer");
    expect(engineerBot([e, bot("x", "Engineer", "w2")], "w1")).toBe(e);
    expect(engineerBot([bot("w", "Writer")], "w1")).toBeNull();
    expect(engineerBot([bot("x", "Engineer", "w2")], "w1")).toBeNull();
  });
});

describe("cardStartGaps", () => {
  it("is null when Start works", () => {
    expect(
      cardStartGaps(card({ project: "viki" }), [bot("e", "Engineer", "w1", "viki")], "w1"),
    ).toBeNull();
  });
  it("is null for a card in a review status", () => {
    expect(cardStartGaps(card({ status: "review" }), [bot("e", "Engineer")], "w1")).toBeNull();
  });
  it("names several project tags", () => {
    const r = cardStartGaps(card({ severalProjects: true }), [bot("e", "Engineer")], "w1");
    expect(r?.gaps).toEqual(["one_tag"]);
  });
  it("asks for a tag when the owner Bot has a folder", () => {
    const e = bot("e", "Engineer", "w1", "viki");
    expect(cardStartGaps(card(), [e], "w1")).toEqual({
      gaps: ["tag"],
      bot: e,
      seat: "engineer",
      seatName: "Engineer",
    });
  });
  it("asks for tag and project when the Engineer has no folder", () => {
    const e = bot("e", "Engineer");
    expect(cardStartGaps(card(), [e], "w1")).toEqual({
      gaps: ["tag", "project"],
      bot: e,
      seat: "engineer",
      seatName: "Engineer",
    });
  });
  it("asks for tag and Bot when Engineer owns but has no Bot, taking the seat from the slug", () => {
    expect(cardStartGaps(card(), [], "w1")).toEqual({
      gaps: ["tag", "bot"],
      bot: null,
      seat: "engineer",
      seatName: "Engineer",
    });
  });
  it("ignores an Engineer Bot of another vault", () => {
    const r = cardStartGaps(card(), [bot("e", "Engineer", "w2", "viki")], "w1");
    expect(r?.gaps).toEqual(["tag", "bot"]);
    expect(r?.bot).toBeNull();
  });
  it("stays silent for a vault-only Writer card with no tag and no folder", () => {
    expect(cardStartGaps(card({ owners: ["writer"] }), [bot("w", "Writer")], "w1")).toBeNull();
    expect(cardStartGaps(card({ owners: ["writer"] }), [], "w1")).toBeNull();
    expect(cardStartGaps(card({ owners: [] }), [], "w1")).toBeNull();
  });
  it("asks for a Bot when a tagged card has no owner Bot", () => {
    const r = cardStartGaps(card({ project: "viki" }), [], "w1");
    expect(r).toEqual({ gaps: ["bot"], bot: null, seat: "engineer", seatName: "Engineer" });
    const none = cardStartGaps(card({ project: "viki", owners: [] }), [], "w1");
    expect(none).toEqual({ gaps: ["bot"], bot: null, seat: null, seatName: null });
  });
  it("asks for the project when the owner Bot's folder is another one", () => {
    const e = bot("e", "Engineer", "w1", "other");
    expect(cardStartGaps(card({ project: "viki" }), [e], "w1")).toEqual({
      gaps: ["project"],
      bot: e,
      seat: "engineer",
      seatName: "Engineer",
    });
    const bare = bot("e", "Engineer");
    expect(cardStartGaps(card({ project: "viki" }), [bare], "w1")?.gaps).toEqual(["project"]);
  });
});
