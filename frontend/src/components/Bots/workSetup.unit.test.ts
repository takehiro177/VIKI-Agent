import { describe, expect, it } from "vitest";
import type { BotRow } from "../../clients/messaging/botsApi";
import type { KanbanCard } from "../Kanban/kanbanCards";
import { cardStartGaps } from "./workSetup";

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
  it("is null for a card with no tag whose owner has a Bot, with or without a folder", () => {
    expect(cardStartGaps(card(), [bot("e", "Engineer", "w1", "viki")], "w1")).toBeNull();
    expect(cardStartGaps(card(), [bot("e", "Engineer")], "w1")).toBeNull();
  });
  it("is null for a tagged card whose Bot has no folder or another folder", () => {
    expect(cardStartGaps(card({ project: "viki" }), [bot("e", "Engineer")], "w1")).toBeNull();
    expect(
      cardStartGaps(card({ project: "viki" }), [bot("e", "Engineer", "w1", "other")], "w1"),
    ).toBeNull();
  });
  it("asks for a Bot when Engineer owns a card with no tag but has no Bot, taking the seat from the slug", () => {
    expect(cardStartGaps(card(), [], "w1")).toEqual({
      gaps: ["bot"],
      bot: null,
      seat: "engineer",
      seatName: "Engineer",
    });
  });
  it("ignores an Engineer Bot of another vault", () => {
    const r = cardStartGaps(card(), [bot("e", "Engineer", "w2", "viki")], "w1");
    expect(r?.gaps).toEqual(["bot"]);
    expect(r?.bot).toBeNull();
  });
  it("asks for a Bot for a card with no tag whose Writer or owner seat has no Bot", () => {
    expect(cardStartGaps(card({ owners: ["writer"] }), [bot("w", "Writer")], "w1")).toBeNull();
    expect(cardStartGaps(card({ owners: ["writer"] }), [], "w1")?.gaps).toEqual(["bot"]);
    expect(cardStartGaps(card({ owners: [] }), [], "w1")?.gaps).toEqual(["bot"]);
  });
  it("asks for a Bot when a tagged card has no owner Bot", () => {
    const r = cardStartGaps(card({ project: "viki" }), [], "w1");
    expect(r).toEqual({ gaps: ["bot"], bot: null, seat: "engineer", seatName: "Engineer" });
    const none = cardStartGaps(card({ project: "viki", owners: [] }), [], "w1");
    expect(none).toEqual({ gaps: ["bot"], bot: null, seat: null, seatName: null });
  });
});
