import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { type ReviewApi, ReviewApiError, type ReviewJson } from "../../clients/code/reviewApi";
import { WorkBranch } from "./WorkBranch";

afterEach(cleanup);

const W = "00000000-0000-4000-8000-0000000000a1";
const T = "00000000-0000-4000-8000-0000000000b1";
const OID = "a1b2c3d4e5f6".padEnd(40, "0");
const NOW = Date.parse("2026-12-06T12:00:00Z");

function answer(over: { commits?: number; files?: number; ahead?: number } = {}): ReviewJson {
  const commits = Array.from({ length: over.commits ?? 2 }, (_, i) => ({
    oid: `${i}${OID.slice(1)}`,
    subject: `Fix thing ${i}`,
    committed_at: "2026-12-06T09:00:00Z",
  }));
  const paths = Array.from({ length: over.files ?? 2 }, (_, i) => ({
    path: `src/f${i}.ts`,
    change: "modified" as const,
    kind: "text" as const,
    added: 2,
    deleted: 1,
  }));
  return {
    workspace_id: W,
    worktree_id: T,
    branch: "b",
    head_oid: OID,
    in_progress: false,
    entries: [
      {
        path: "src/f0.ts",
        change: "modified",
        kind: "text",
        digest: "d".repeat(64),
        added: 1,
        deleted: 0,
      },
    ],
    truncated: false,
    remote: null,
    remote_state: "none",
    remote_oid: null,
    pull_request_url: null,
    integration: {
      target_branch: "origin/main",
      target_oid: OID,
      merge_base: OID,
      fast_forward: false,
      ahead: over.ahead ?? commits.length,
      behind: 0,
      commits,
      commits_truncated: false,
      paths,
      paths_truncated: false,
    },
  };
}

function apiOf(review: () => Promise<ReviewJson>) {
  const fn = vi.fn((..._args: unknown[]) => review());
  return { fn, api: { review: fn } as unknown as ReviewApi };
}

function view(api: ReviewApi, props: Partial<Parameters<typeof WorkBranch>[0]> = {}) {
  const onFold = vi.fn<(key: string, open: boolean) => void>();
  const onOpenChanges = vi.fn<() => void>();
  type Props = Parameters<typeof WorkBranch>[0];
  const base: Props = {
    api,
    workspaceId: W,
    worktreeId: T,
    shown: true,
    reloadKey: "k1",
    folds: new Map<string, boolean>(),
    onFold,
    nowMs: NOW,
    onOpenChanges,
  };
  const ui = (p: Props) => <WorkBranch {...p} />;
  const out = render(ui({ ...base, ...props }));
  return {
    ...out,
    again: (next: Partial<Props>) => out.rerender(ui({ ...base, ...props, ...next })),
    base: { onFold, onOpenChanges },
  };
}

const flush = () => act(async () => {});

test("nothing is read while the tab is hidden, one read on show, one per new reloadKey", async () => {
  const { api, fn } = apiOf(async () => answer());
  const out = view(api, { shown: false });
  await flush();
  expect(fn).not.toHaveBeenCalled();
  out.again({ shown: false, reloadKey: "k2" });
  await flush();
  expect(fn).not.toHaveBeenCalled();
  out.again({ shown: true, reloadKey: "k2" });
  await flush();
  expect(fn).toHaveBeenCalledTimes(1);
  expect(fn.mock.calls[0]?.[0]).toBe(W);
  expect(fn.mock.calls[0]?.[1]).toBe(T);
  expect(fn.mock.calls[0]?.[3]).toEqual({ range: "base" });
  out.again({ shown: true, reloadKey: "k2" });
  await flush();
  expect(fn).toHaveBeenCalledTimes(1);
  out.again({ shown: true, reloadKey: "k3" });
  await flush();
  expect(fn).toHaveBeenCalledTimes(2);
});

test("a read in flight is aborted when the key changes", async () => {
  let signal: AbortSignal | undefined;
  const fn = vi.fn((_w: string, _t: string | null, s?: AbortSignal) => {
    signal = s;
    return new Promise<ReviewJson>(() => {});
  });
  const out = view({ review: fn } as unknown as ReviewApi);
  out.again({ reloadKey: "k2" });
  expect(signal).toBeDefined();
  expect(fn.mock.calls[0]?.[2]?.aborted).toBe(true);
});

test("Changes lists the union of the commits and the uncommitted files, with a dot on the uncommitted one", async () => {
  const { api } = apiOf(async () => answer());
  view(api);
  await flush();
  expect(screen.getByRole("button", { name: "Changes" }).getAttribute("aria-expanded")).toBe(
    "true",
  );
  expect(screen.getByText("2 files · +5 −2")).toBeTruthy();
  const rows = screen.getAllByTitle("Open the worktree's changes");
  expect(rows).toHaveLength(2);
  expect(within(rows[0] as HTMLElement).getByText("f0.ts")).toBeTruthy();
  expect(within(rows[0] as HTMLElement).getByLabelText("Not committed")).toBeTruthy();
  expect(within(rows[0] as HTMLElement).getByText("+3 −1")).toBeTruthy();
  expect(within(rows[1] as HTMLElement).queryByLabelText("Not committed")).toBeNull();
  expect(within(rows[0] as HTMLElement).getByLabelText("Modified").textContent).toBe("M");
});

test("selecting a Changes row opens the worktree's changes", async () => {
  const { api } = apiOf(async () => answer());
  const out = view(api);
  await flush();
  fireEvent.click(screen.getAllByTitle("Open the worktree's changes")[1] as HTMLElement);
  expect(out.base.onOpenChanges).toHaveBeenCalledTimes(1);
});

test("more than six rows show five and a Show all step", async () => {
  const { api } = apiOf(async () => answer({ files: 8 }));
  view(api);
  await flush();
  expect(screen.getAllByTitle("Open the worktree's changes")).toHaveLength(5);
  fireEvent.click(screen.getByRole("button", { name: "Show all 8" }));
  expect(screen.getAllByTitle("Open the worktree's changes")).toHaveLength(8);
});

test("Commits is folded by default and lists sha, subject and age when opened", async () => {
  const { api } = apiOf(async () => answer());
  const out = view(api);
  await flush();
  const head = screen.getByRole("button", { name: "Commits" });
  expect(head.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByText("2 ahead of origin/main")).toBeTruthy();
  expect(screen.queryByText("Fix thing 0")).toBeNull();
  fireEvent.click(head);
  expect(out.base.onFold).toHaveBeenCalledWith("work.commits", true);
  out.again({ folds: new Map([["work.commits", true]]) });
  expect(screen.getByText("Fix thing 0")).toBeTruthy();
  expect(screen.getByText("01b2c3d")).toBeTruthy();
  expect(screen.getAllByText("3h")).toHaveLength(2);
});

test("a stored fold closes Changes", async () => {
  const { api } = apiOf(async () => answer());
  const out = view(api, { folds: new Map([["work.changes", false]]) });
  await flush();
  expect(screen.getByRole("button", { name: "Changes" }).getAttribute("aria-expanded")).toBe(
    "false",
  );
  expect(screen.queryByText("f0.ts")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Changes" }));
  expect(out.base.onFold).toHaveBeenCalledWith("work.changes", true);
});

test("no integration: Commits is not drawn and Changes shows the uncommitted files", async () => {
  const { api } = apiOf(async () => ({ ...answer(), integration: null }));
  view(api);
  await flush();
  expect(screen.queryByRole("button", { name: "Commits" })).toBeNull();
  expect(screen.getAllByTitle("Open the worktree's changes")).toHaveLength(1);
});

test("a worktree with nothing to compare with says its commits are unknown; the main checkout does not", async () => {
  const { api } = apiOf(async () => ({ ...answer(), entries: [], integration: null }));
  const out = view(api);
  await flush();
  expect(out.container.textContent).toContain("No uncommitted changes.");
  expect(out.container.textContent).not.toContain("No file changes.");
  expect(out.container.textContent).toContain("Commits can't be listed");
  out.unmount();
  const checkout = apiOf(async () => ({
    ...answer(),
    worktree_id: null,
    entries: [],
    integration: null,
  }));
  const main = view(checkout.api, { worktreeId: null });
  await flush();
  expect(main.container.textContent).toContain("No file changes.");
  expect(main.container.textContent).not.toContain("Commits can't be listed");
});

test("ahead 0 hides Commits and Changes confirms a clean checkout", async () => {
  const empty = answer({ commits: 0, files: 0, ahead: 0 });
  empty.entries = [];
  const { api } = apiOf(async () => empty);
  const out = view(api);
  await flush();
  expect(out.container.textContent).toContain("No file changes.");
  expect(screen.queryByRole("button", { name: "Commits" })).toBeNull();
});

test("a null target branch says ahead without a base", async () => {
  const review = answer();
  if (review.integration) review.integration.target_branch = null;
  const { api } = apiOf(async () => review);
  view(api);
  await flush();
  expect(screen.getByText("2 ahead")).toBeTruthy();
});

test("a failed read says so and Retry reads again", async () => {
  const fn = vi
    .fn()
    .mockRejectedValueOnce(new ReviewApiError("unavailable"))
    .mockResolvedValueOnce(answer());
  view({ review: fn } as unknown as ReviewApi);
  await flush();
  expect(screen.getByText("The changes couldn't be read.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await flush();
  expect(fn).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "Changes" })).toBeTruthy();
  expect(screen.queryByText("The changes couldn't be read.")).toBeNull();
});

test("a trust refusal draws nothing, because the card already asks to trust the project", async () => {
  const { api } = apiOf(async () => {
    throw new ReviewApiError("trust_required");
  });
  const out = view(api);
  await flush();
  expect(out.container.innerHTML).toBe("");
});

test("an older server's invalid_query for range=base draws nothing, with no Retry", async () => {
  const { api } = apiOf(async () => {
    throw new ReviewApiError("invalid_query");
  });
  const out = view(api);
  await flush();
  expect(out.container.innerHTML).toBe("");
});

test("another worktree shows loading, not the last one's rows, and a late answer for the last one is ignored", async () => {
  const T2 = "00000000-0000-4000-8000-0000000000b2";
  let first: (value: ReviewJson) => void = () => {};
  const fn = vi
    .fn()
    .mockImplementationOnce(() => new Promise<ReviewJson>((resolve) => (first = resolve)))
    .mockImplementation(() => new Promise<ReviewJson>(() => {}));
  const out = view({ review: fn } as unknown as ReviewApi);
  await flush();
  out.again({ worktreeId: T2 });
  await flush();
  expect(screen.getByText("Loading…")).toBeTruthy();
  await act(async () => first(answer()));
  expect(screen.getByText("Loading…")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Changes" })).toBeNull();
});

test("a worktree switch after rows were shown clears them at once", async () => {
  const T2 = "00000000-0000-4000-8000-0000000000b2";
  const fn = vi
    .fn()
    .mockResolvedValueOnce(answer())
    .mockImplementation(() => new Promise<ReviewJson>(() => {}));
  const out = view({ review: fn } as unknown as ReviewApi);
  await flush();
  expect(screen.getByRole("button", { name: "Changes" })).toBeTruthy();
  out.again({ worktreeId: T2 });
  await flush();
  expect(screen.queryByRole("button", { name: "Changes" })).toBeNull();
  expect(screen.getByText("Loading…")).toBeTruthy();
});

test("a cut list says how many are listed", async () => {
  const review = answer();
  if (review.integration) review.integration.paths_truncated = true;
  const { api } = apiOf(async () => review);
  view(api);
  await flush();
  expect(screen.getByText("Only the first 2 files are listed.")).toBeTruthy();
});
