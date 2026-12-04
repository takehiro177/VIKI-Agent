import { describe, expect, it } from "vitest";
import { shownRows } from "./botHomeGroups";
import { type WrittenRow, writtenDays, writtenLabel, writtenTime } from "./botWrittenRows";

// Local noon of a fixed day, so every stamp built from it lands on the intended local day
// in any time zone.
const NOW = new Date(2026, 11, 4, 12, 0, 0).getTime();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const row = (at: number, path = "a.md"): WrittenRow => ({
  place: "vault",
  path,
  folder: null,
  at: new Date(at).toISOString(),
});

describe("writtenDays", () => {
  it("labels Today, Yesterday and a local date, keeping order", () => {
    const rows = [row(NOW - HOUR), row(NOW - 2 * HOUR), row(NOW - DAY), row(NOW - 3 * DAY)];
    const groups = writtenDays(rows, NOW);
    expect(groups.map((group) => group.label)).toEqual(["Today", "Yesterday", "2026-12-01"]);
    expect(groups.map((group) => group.rows.length)).toEqual([2, 1, 1]);
    expect(groups[0]?.rows).toEqual([rows[0], rows[1]]);
    expect(writtenDays([], NOW)).toEqual([]);
  });
  it("splits at local midnight", () => {
    const midnight = new Date(2026, 11, 4, 0, 0, 0).getTime();
    const groups = writtenDays([row(midnight), row(midnight - 1)], NOW);
    expect(groups.map((group) => group.label)).toEqual(["Today", "Yesterday"]);
  });
});

describe("writtenLabel", () => {
  it("splits a vault path at the last slash", () => {
    expect(writtenLabel(row(NOW, "30-knowledge/a/b.md"))).toEqual({
      name: "b.md",
      folder: "30-knowledge/a",
    });
    expect(writtenLabel(row(NOW, "b.md"))).toEqual({ name: "b.md", folder: "" });
  });
  it("prefixes a folder row with its folder name", () => {
    const base = { ...row(NOW, "src/x.ts"), place: "folder" as const, folder: "code-wt" };
    expect(writtenLabel(base)).toEqual({ name: "x.ts", folder: "code-wt/src" });
    expect(writtenLabel({ ...base, path: "x.ts" })).toEqual({ name: "x.ts", folder: "code-wt" });
  });
  it("splits an outside path at either separator", () => {
    const outside = { ...row(NOW), place: "outside" as const };
    expect(writtenLabel({ ...outside, path: "C:\\work\\other\\n.txt" })).toEqual({
      name: "n.txt",
      folder: "C:\\work\\other",
    });
    expect(writtenLabel({ ...outside, path: "/work/other/n.txt" })).toEqual({
      name: "n.txt",
      folder: "/work/other",
    });
  });
});

describe("writtenTime", () => {
  it("formats local HH:MM", () => {
    const at = new Date(2026, 11, 4, 7, 5, 9).toISOString();
    expect(writtenTime(at)).toBe("07:05");
  });
});

describe("rows shown", () => {
  it("reuses shownRows: five, then all six, never hides exactly one", () => {
    expect([5, 6, 7].map((total) => shownRows(total))).toEqual([5, 6, 5]);
  });
});
