// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { WorkspaceJson } from "../clients/app/shellApi";
import { MAX_SHARED, pruned, shareable, sharedIds, withShare } from "./sharedProjects";

function row(id: string, over: Partial<WorkspaceJson> = {}): WorkspaceJson {
  return {
    workspace_id: id,
    kind: "code",
    policy: "ordinary",
    root_available: true,
    persistent: true,
    ...over,
  } as WorkspaceJson;
}

describe("sharedProjects", () => {
  it("caps sharing at three", () => {
    expect(MAX_SHARED).toBe(3);
  });

  it("shareable needs a trusted, present, persistent code row", () => {
    expect(shareable(row("a"))).toBe(true);
    expect(shareable(row("a", { kind: "vault" }))).toBe(false);
    expect(shareable(row("a", { kind: "scratch" }))).toBe(false);
    expect(shareable(row("a", { policy: "protected" }))).toBe(false);
    expect(shareable(row("a", { root_available: false }))).toBe(false);
    expect(shareable(row("a", { persistent: false }))).toBe(false);
  });

  it("sharedIds parses the stored JSON and tolerates bad input", () => {
    expect(sharedIds('["b","a"]')).toEqual(["b", "a"]);
    expect(sharedIds("nope")).toEqual([]);
    expect(sharedIds('{"a":1}')).toEqual([]);
    expect(sharedIds(undefined)).toEqual([]);
    expect(sharedIds('["a",3,null]')).toEqual(["a"]);
  });

  it("withShare adds sorted, removes, and ignores unshareable rows", () => {
    const rows = [
      row("a"),
      row("b"),
      row("c"),
      row("d"),
      row("x", { policy: "untrusted" as never }),
    ];
    expect(withShare(["c"], "a", true, rows)).toEqual(["a", "c"]);
    expect(withShare(["a", "c"], "a", false, rows)).toEqual(["c"]);
    expect(withShare(["a"], "a", true, rows)).toEqual(["a"]);
    expect(withShare(["a"], "x", true, rows)).toEqual(["a"]);
    expect(withShare(["a"], "nope", true, rows)).toEqual(["a"]);
  });

  it("withShare refuses a new share at the cap but still allows removal", () => {
    const rows = [row("a"), row("b"), row("c"), row("d")];
    expect(withShare(["a", "b", "c"], "d", true, rows)).toEqual(["a", "b", "c"]);
    expect(withShare(["a", "b", "c"], "c", false, rows)).toEqual(["a", "b"]);
  });

  it("pruned drops ids whose row is gone or no longer trusted, keeping a missing folder", () => {
    const rows = [
      row("a"),
      row("b", { policy: "untrusted" as never }),
      row("m", { root_available: false }),
    ];
    expect(pruned(["m", "a", "b", "gone"], rows)).toEqual(["a", "m"]);
    expect(pruned([], rows)).toEqual([]);
  });
});
