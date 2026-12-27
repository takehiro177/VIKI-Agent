import type { ReviewChange, ReviewJson } from "../clients/code/reviewApi";

export interface BranchRow {
  path: string;
  letter: "A" | "M" | "D";
  /** The last path segment. */
  name: string;
  /** The parent folder, empty at the root. */
  dir: string;
  added: number | null;
  deleted: number | null;
  /** Present in the worktree's own changes, not only in the commits ahead of the base. */
  uncommitted: boolean;
}

export interface BranchRows {
  rows: BranchRow[];
  files: number;
  added: number;
  deleted: number;
  /** Either read listed fewer paths than the branch changed. */
  cut: boolean;
}

interface Side {
  change: ReviewChange;
  added?: number | null;
  deleted?: number | null;
}

const LETTER = { added: "A", modified: "M", deleted: "D" } as const;

// null + null stays null so a binary file shows no counts rather than "+0 −0".
const sum = (a: number | null | undefined, b: number | null | undefined): number | null =>
  a == null && b == null ? null : (a ?? 0) + (b ?? 0);

// `base` is the committed change against the base, `work` the uncommitted one on top: a file
// deleted since is deleted, one added in a commit is still new to the base however much it was
// edited after.
function letter(base: Side | undefined, work: Side | undefined): BranchRow["letter"] {
  if (work?.change === "deleted") return "D";
  if (base?.change === "added") return "A";
  if (base?.change === "deleted" && work) return "M";
  return LETTER[(work ?? base)?.change ?? "modified"];
}

/** The Changes section's rows: the commits ahead of the base and the uncommitted entries, merged by path. */
export function branchRows(review: ReviewJson): BranchRows {
  const committed = new Map<string, Side>();
  for (const row of review.integration?.paths ?? []) committed.set(row.path, row);
  const uncommitted = new Map<string, Side>();
  for (const row of review.entries) uncommitted.set(row.path, row);
  // Added in a commit and deleted since: against the base the path never existed, so no row.
  const paths = [...new Set([...committed.keys(), ...uncommitted.keys()])]
    .filter(
      (path) =>
        !(committed.get(path)?.change === "added" && uncommitted.get(path)?.change === "deleted"),
    )
    .sort();
  const rows = paths.map((path): BranchRow => {
    const base = committed.get(path);
    const work = uncommitted.get(path);
    // A repository inside the folder is listed with a slash at its end.
    const bare = path.replace(/\/+$/, "");
    const slash = bare.lastIndexOf("/");
    return {
      path,
      letter: letter(base, work),
      name: bare.slice(slash + 1),
      dir: slash < 0 ? "" : bare.slice(0, slash),
      added: sum(base?.added, work?.added),
      deleted: sum(base?.deleted, work?.deleted),
      uncommitted: work !== undefined,
    };
  });
  return {
    rows,
    files: rows.length,
    added: rows.reduce((total, row) => total + (row.added ?? 0), 0),
    deleted: rows.reduce((total, row) => total + (row.deleted ?? 0), 0),
    cut: (review.integration?.paths_truncated ?? false) || review.truncated,
  };
}
