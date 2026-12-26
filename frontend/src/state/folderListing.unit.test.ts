// @vitest-environment node
import { describe, expect, it } from "vitest";
import { folderListing } from "./folderListing";

describe("folderListing", () => {
  it("matches whole prefix segments and optionally direct children", () => {
    const raw = {
      entries: [
        { ref: "bot-memory/id/MEMORY.md", bytes: 12, modified: 1 },
        { ref: "bot-memory/id/topics/a.md", bytes: 13, modified: 2 },
        { ref: "bot-memory/id-other/MEMORY.md", bytes: 14, modified: 3 },
        { ref: "Bot-memory/id/MEMORY.md", bytes: 15, modified: 4 },
        { ref: "bot-memory/other/MEMORY.md", bytes: 16, modified: 5 },
      ],
      partial: true,
      partial_reasons: ["depth_limit"],
      omitted: 2,
    };

    expect(folderListing(raw, "bot-memory/id", false)).toEqual({
      entries: raw.entries.slice(0, 2),
      partial: true,
      partial_reasons: ["depth_limit"],
      omitted: 2,
    });
    expect(folderListing(raw, "bot-memory/id", true)).toEqual({
      entries: [raw.entries[0]],
      partial: true,
      partial_reasons: ["depth_limit"],
      omitted: 2,
    });
  });

  it("accepts optional selected bytes and modified but ignores malformed off-folder metadata", () => {
    expect(
      folderListing(
        {
          entries: [
            { ref: "kanban/a.md" },
            { ref: "kanban/b.md", modified: 1.5 },
            { ref: "kanban/c.md", bytes: "bad" },
            { ref: "other/c.md", modified: "bad", bytes: "bad" },
          ],
          partial: false,
          partial_reasons: [],
          omitted: 0,
        },
        "kanban",
        true,
      ).entries,
    ).toEqual([
      { ref: "kanban/a.md" },
      { ref: "kanban/b.md", modified: 1.5 },
      { ref: "kanban/c.md", bytes: "bad" },
    ]);
  });

  it("lists the whole vault for an empty prefix, with the same row checks", () => {
    const raw = {
      entries: [
        { ref: "Home.md", modified: 1 },
        { ref: "30-knowledge/a.md", bytes: 3 },
        { ref: "30-knowledge/deep/b.md" },
      ],
      partial: true,
      partial_reasons: ["entry_limit"],
      omitted: 4,
    };
    expect(folderListing(raw, "", false)).toEqual({
      entries: raw.entries,
      partial: true,
      partial_reasons: ["entry_limit"],
      omitted: 4,
    });
    expect(folderListing(raw, "", true).entries).toEqual([raw.entries[0]]);
    const base = { partial: false, partial_reasons: [], omitted: 0 };
    const invalid = [
      { ...base, entries: [{ ref: "a.md" }, { ref: "a.md" }] },
      { ...base, entries: [{ ref: "a.md", modified: "bad" }] },
      { ...base, entries: [{ ref: "/a.md" }] },
      { ...base, entries: [{ ref: "a//b.md" }] },
      { ...base, entries: [{ ref: "dir/" }] },
      { ...base, entries: [{ ref: "a.md" }, null] },
      { ...base, entries: [{ ref: 5 }] },
      { ...base, entries: [{}] },
      { ...base, partial: "no", entries: [] },
    ];
    for (const bad of invalid)
      expect(() => folderListing(bad, "", false)).toThrow("invalid_response");
    expect(folderListing({ ...base, entries: [] }, "", false).entries).toEqual([]);
  });

  it("still rejects every other malformed prefix", () => {
    const raw = { entries: [], partial: false, partial_reasons: [], omitted: 0 };
    for (const prefix of ["/a", "a/", "a//b", "a/./b", "a/../b", "."])
      expect(() => folderListing(raw, prefix, false)).toThrow("invalid_response");
    expect(() => folderListing(raw, undefined as unknown as string, false)).toThrow(
      "invalid_response",
    );
  });

  it("rejects malformed envelopes, nonobject rows, selected rows and duplicates", () => {
    const base = {
      entries: [{ ref: "kanban/a.md" }],
      partial: false,
      partial_reasons: [],
      omitted: 0,
    };
    const invalid = [
      { ...base, partial: 1 },
      { ...base, partial_reasons: [1] },
      { ...base, omitted: -1 },
      { ...base, entries: [{ ref: "else/a.md" }, null] },
      { ...base, entries: [{ ref: "kanban/" }] },
      { ...base, entries: [{ ref: "kanban/a.md", modified: "bad" }] },
      { ...base, entries: [{ ref: "kanban/a.md" }, { ref: "kanban/a.md" }] },
    ];
    for (const raw of invalid)
      expect(() => folderListing(raw, "kanban", true)).toThrow("invalid_response");
  });
});
