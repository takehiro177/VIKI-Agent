// @vitest-environment node
import { expect, test } from "vitest";
import type { ReviewJson } from "../clients/code/reviewApi";
import { branchRows } from "./branchRows";

const OID = "1".repeat(40);

function review(parts: {
  entries?: ReviewJson["entries"];
  paths?: NonNullable<ReviewJson["integration"]>["paths"];
  truncated?: boolean;
  pathsTruncated?: boolean;
  integration?: boolean;
}): ReviewJson {
  return {
    workspace_id: "w",
    worktree_id: "t",
    branch: "b",
    head_oid: OID,
    in_progress: false,
    entries: parts.entries ?? [],
    truncated: parts.truncated ?? false,
    remote: null,
    remote_state: "none",
    remote_oid: null,
    pull_request_url: null,
    integration:
      parts.integration === false
        ? null
        : {
            target_branch: "origin/main",
            target_oid: OID,
            merge_base: OID,
            fast_forward: false,
            ahead: 1,
            behind: 0,
            commits: [],
            commits_truncated: false,
            paths: parts.paths ?? [],
            paths_truncated: parts.pathsTruncated ?? false,
          },
  };
}

test("a path in both reads becomes one row, uncommitted, with the counts added up", () => {
  const out = branchRows(
    review({
      paths: [{ path: "src/a.ts", change: "modified", kind: "text", added: 10, deleted: 2 }],
      entries: [
        { path: "src/a.ts", change: "modified", kind: "text", digest: "d", added: 3, deleted: 1 },
      ],
    }),
  );
  expect(out.rows).toEqual([
    {
      path: "src/a.ts",
      letter: "M",
      name: "a.ts",
      dir: "src",
      added: 13,
      deleted: 3,
      uncommitted: true,
    },
  ]);
  expect(out.files).toBe(1);
  expect([out.added, out.deleted]).toEqual([13, 3]);
});

test("a file added in a commit and deleted since gives no row and no counts", () => {
  const out = branchRows(
    review({
      paths: [
        { path: "tmp/scratch.txt", change: "added", kind: "text", added: 10, deleted: 0 },
        { path: "keep.ts", change: "added", kind: "text", added: 2, deleted: 0 },
      ],
      entries: [
        {
          path: "tmp/scratch.txt",
          change: "deleted",
          kind: "text",
          digest: "d",
          added: 0,
          deleted: 10,
        },
      ],
    }),
  );
  expect(out.rows.map((row) => row.path)).toEqual(["keep.ts"]);
  expect([out.files, out.added, out.deleted]).toEqual([1, 2, 0]);
});

test("rows from either read are sorted by path; only entries are uncommitted", () => {
  const out = branchRows(
    review({
      paths: [{ path: "z.ts", change: "added", kind: "text", added: 4, deleted: 0 }],
      entries: [{ path: "a/b.ts", change: "deleted", kind: "text", added: null, deleted: null }],
    }),
  );
  expect(out.rows.map((r) => [r.path, r.letter, r.uncommitted, r.dir, r.name])).toEqual([
    ["a/b.ts", "D", true, "a", "b.ts"],
    ["z.ts", "A", false, "", "z.ts"],
  ]);
});

test("null counts on both sides stay null; one side's count survives", () => {
  const out = branchRows(
    review({
      paths: [
        { path: "x.bin", change: "added", kind: "binary", added: null, deleted: null },
        { path: "y.ts", change: "modified", kind: "text", added: 5 },
      ],
      entries: [
        { path: "x.bin", change: "added", kind: "binary", added: null, deleted: null },
        { path: "y.ts", change: "modified", kind: "text", digest: "d", added: null, deleted: 2 },
      ],
    }),
  );
  expect(out.rows.map((r) => [r.added, r.deleted])).toEqual([
    [null, null],
    [5, 2],
  ]);
});

test("added in a commit and edited since stays A; deleted since is D", () => {
  const out = branchRows(
    review({
      paths: [
        { path: "n.ts", change: "added", kind: "text", added: 1, deleted: 0 },
        { path: "o.ts", change: "modified", kind: "text", added: 1, deleted: 0 },
      ],
      entries: [
        { path: "n.ts", change: "modified", kind: "text", digest: "d", added: 1, deleted: 0 },
        { path: "o.ts", change: "deleted", kind: "text", added: null, deleted: null },
      ],
    }),
  );
  expect(out.rows.map((r) => r.letter)).toEqual(["A", "D"]);
});

test("a repository inside the folder keeps its name and its slash", () => {
  const { rows } = branchRows(
    review({
      entries: [
        {
          path: "vendor/lib/",
          change: "added",
          kind: "nested_repository",
          digest: "d",
          added: null,
          deleted: null,
        },
      ],
    }),
  );
  expect(rows.map((r) => [r.path, r.name, r.dir])).toEqual([["vendor/lib/", "lib", "vendor"]]);
});

test("without an integration read the rows are the uncommitted entries; a cut in either read is a cut", () => {
  const solo = branchRows(
    review({
      integration: false,
      entries: [{ path: "a.ts", change: "added", kind: "text", digest: "d" }],
    }),
  );
  expect(solo.rows).toHaveLength(1);
  expect(solo.rows[0]?.added).toBeNull();
  expect(solo.cut).toBe(false);
  expect(branchRows(review({ pathsTruncated: true })).cut).toBe(true);
  expect(branchRows(review({ truncated: true })).cut).toBe(true);
});

test("a committed deletion followed by a local recreation modifies the base file", () => {
  const out = branchRows(
    review({
      paths: [{ path: "a.txt", change: "deleted", kind: "text", added: 0, deleted: 3 }],
      entries: [
        { path: "a.txt", change: "added", kind: "text", digest: "d", added: 4, deleted: 0 },
      ],
    }),
  );
  expect(out.rows).toMatchObject([
    { path: "a.txt", letter: "M", uncommitted: true, added: 4, deleted: 3 },
  ]);
  expect([out.files, out.added, out.deleted]).toEqual([1, 4, 3]);
});
