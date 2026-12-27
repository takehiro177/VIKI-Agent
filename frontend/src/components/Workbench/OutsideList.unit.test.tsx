import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type {
  OutsideApi,
  OutsideListingJson,
  OutsideRemovalJson,
  OutsideRowJson,
} from "../../clients/code/outsideApi";
import { RootsApiError } from "../../clients/code/rootsApi";
import { en as EN } from "../../i18n/index";
import { resetRoots, useRoots } from "../../state/sessionRoots";
import { OutsideList } from "./OutsideList";

const W = "00000000-0000-4000-8000-0000000000a1";
const oid = (n: number) => String(n).padStart(40, "0").replace(/0/g, "a").slice(0, 40);

afterEach(() => {
  cleanup();
  resetRoots();
  vi.restoreAllMocks();
});

const folder = (rootId: string | null = "1:2") =>
  ({
    workspace_id: W,
    kind: "code",
    name: "Alpha",
    policy: "ordinary",
    policy_revision: 3,
    root_physical_id: rootId ?? undefined,
    root: "x",
    root_available: true,
  }) as WorkspaceJson;

let counter = 0;
const row = (over: Partial<OutsideRowJson> = {}): OutsideRowJson => {
  counter += 1;
  return {
    path: `C:\\outside\\wt${counter}`,
    branch: `feat/b${counter}`,
    head: oid(counter),
    class: "outside",
    verdict: "clean",
    count: null,
    lockReason: "",
    remove: true,
    adopt: true,
    forget: false,
    unlockNeeded: false,
    ignoredCount: 0,
    ignored: [],
    merge: null,
    prNumber: null,
    prOpen: false,
    ...over,
  };
};
const merged = (over: Partial<OutsideRowJson> = {}) =>
  row({ verdict: "merged", merge: "git", ...over });
const holding = (count: number | null, names: string[] = [], over: Partial<OutsideRowJson> = {}) =>
  row({ ignoredCount: count, ignored: names, ...over });
const locked = (over: Partial<OutsideRowJson> = {}) =>
  row({ verdict: "locked", lockReason: "held by a script", unlockNeeded: true, ...over });
const gone = (over: Partial<OutsideRowJson> = {}) =>
  row({
    class: "missing",
    verdict: "gone",
    remove: false,
    adopt: false,
    forget: true,
    ...over,
  });

const listing = (rows: OutsideRowJson[], claudeCount = 0): OutsideListingJson => ({
  rows,
  claudeCount,
  base: ["main"],
});
const removed: OutsideRemovalJson = { outcome: "removed", reason: null, ignoredCount: 0 };

function stub(rows: OutsideRowJson[], over: Partial<OutsideApi> = {}, claudeCount = 0): OutsideApi {
  return {
    list: vi.fn().mockResolvedValue(listing(rows, claudeCount)),
    remove: vi.fn().mockResolvedValue(removed),
    adopt: vi.fn().mockResolvedValue({}),
    move: vi.fn(),
    ...over,
  };
}

const settle = () => act(async () => {});

async function setup(api: OutsideApi, open = true, onArchived = vi.fn()) {
  render(<OutsideList api={api} folder={folder()} onArchived={onArchived} />);
  await settle();
  if (open) {
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    await settle();
  }
}

const rowOf = (path: string) => {
  const li = screen.getByText(path).closest("li");
  if (!li) throw new Error(`no row for ${path}`);
  return within(li);
};
const box = (path: string) => rowOf(path).getByRole("checkbox") as HTMLInputElement;
const click = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};
const dialog = () => screen.getByRole("alertdialog");
const defer = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
};

test("it shows the loading words while Git is asked", async () => {
  const wait = defer<OutsideListingJson>();
  render(
    <OutsideList
      api={stub([], { list: vi.fn().mockReturnValue(wait.promise) })}
      folder={folder()}
    />,
  );
  await settle();
  expect(screen.getByText("Checking the worktrees Git lists…")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
});

test("it shows the empty words when Git lists no other worktrees", async () => {
  await setup(stub([]), false);
  expect(
    screen.getByText("Git lists no worktrees made outside VIKI Agent for this project."),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
});

test("it shows the error words and Review tries again", async () => {
  const list = vi
    .fn()
    .mockRejectedValueOnce(new RootsApiError("git_failed"))
    .mockResolvedValueOnce(listing([row()]));
  await setup(stub([], { list }), false);
  expect(screen.getByRole("alert").textContent).toBe("Couldn't read the worktree list.");
  await click("Review");
  expect(list).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("it shows the untrusted-folder words when the list is refused as trust_required", async () => {
  const list = vi.fn().mockRejectedValue(new RootsApiError("trust_required"));
  await setup(stub([], { list }), false);
  expect(screen.getByRole("alert").textContent).toBe(
    "This project's folder isn't trusted now, so the list can't be read.",
  );
});

test("a collapsed line shows the count and Review opens the rows", async () => {
  const a = row();
  await setup(stub([a, row()]), false);
  expect(screen.getByText("Worktrees made outside VIKI Agent (2)")).toBeTruthy();
  expect(screen.queryByText(a.path)).toBeNull();
  const review = screen.getByRole("button", { name: "Review" });
  expect(review.getAttribute("aria-expanded")).toBe("false");
  await click("Review");
  expect(screen.getByText(a.path)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Review" }).getAttribute("aria-expanded")).toBe("true");
});

test("a row shows its path, branch and verdict in words", async () => {
  const dirty = row({ verdict: "has_changes", count: 4 });
  const ahead = row({ verdict: "only_here", count: 2 });
  const base = row({ verdict: "holds_base", branch: "main", remove: false, adopt: false });
  const clean = row();
  await setup(stub([dirty, ahead, base, clean, gone()]));
  expect(rowOf(dirty.path).getByText(dirty.branch ?? "")).toBeTruthy();
  expect(rowOf(dirty.path).getByText("4 uncommitted changes")).toBeTruthy();
  expect(rowOf(ahead.path).getByText("2 commits on no other branch or remote")).toBeTruthy();
  expect(rowOf(base.path).getByText("Holds main")).toBeTruthy();
  expect(rowOf(clean.path).getByText("Clean")).toBeTruthy();
  expect(screen.getByText("Its folder is gone.")).toBeTruthy();
});

test("a locked row shows its lock reason as text with its own Unlock and remove button", async () => {
  const lock = locked();
  await setup(stub([lock, row()]));
  const mine = rowOf(lock.path);
  expect(mine.getByText("Locked in Git: held by a script")).toBeTruthy();
  expect(mine.getByRole("button", { name: "Unlock and remove" })).toBeTruthy();
  // Only the locked row has the button.
  expect(screen.getAllByRole("button", { name: "Unlock and remove" })).toHaveLength(1);
});

test("a locked gone row offers Unlock and forget", async () => {
  const lock = gone({ verdict: "locked", lockReason: "", unlockNeeded: true });
  await setup(stub([lock]));
  expect(rowOf(lock.path).getByRole("button", { name: "Unlock and forget" })).toBeTruthy();
  expect(rowOf(lock.path).getByText("Locked in Git")).toBeTruthy();
});

test("the Claude Code line counts the trees it made and has no actions", async () => {
  await setup(stub([row()], {}, 3));
  const line = screen.getByText("3 worktrees made by Claude Code are not listed.");
  expect(line.closest("li")).toBeNull();
  expect(line.querySelector("button, input")).toBeNull();
});

test("one of anything reads in the singular", async () => {
  const dirty = row({ verdict: "has_changes", count: 1 });
  const ahead = row({ verdict: "only_here", count: 1 });
  const holds = holding(1, []);
  const names = holding(1, [".env"]);
  await setup(stub([dirty, ahead, holds, names], {}, 1));
  expect(rowOf(dirty.path).getByText("1 uncommitted change")).toBeTruthy();
  expect(rowOf(ahead.path).getByText("1 commit on no other branch or remote")).toBeTruthy();
  expect(
    rowOf(holds.path).getByText("Also holds 1 ignored file or folder that is not archived."),
  ).toBeTruthy();
  expect(
    rowOf(names.path).getByText("Also holds 1 ignored file or folder that is not archived: .env"),
  ).toBeTruthy();
  expect(screen.getByText("1 worktree made by Claude Code is not listed.")).toBeTruthy();
  fireEvent.click(box(ahead.path));
  await click("Remove 1");
  expect(dialog().getAttribute("aria-label")).toBe("Remove 1 worktree?");
});

test("a row with no action has a disabled checkbox", async () => {
  const guarded = row({ verdict: "protected", remove: false, adopt: false });
  await setup(stub([guarded]));
  expect(box(guarded.path).disabled).toBe(true);
});

test("Select all proven merged or gone selects the merged and gone rows and leaves the others", async () => {
  const clean = merged();
  const dirty = row({ verdict: "has_changes", count: 1 });
  const lock = locked();
  const missing = gone();
  await setup(stub([clean, dirty, lock, missing]));
  await click("Select all proven merged or gone");
  expect(box(clean.path).checked).toBe(true);
  expect(box(missing.path).checked).toBe(true);
  expect(box(dirty.path).checked).toBe(false);
  expect(box(lock.path).checked).toBe(false);
  expect(screen.getByText("2 selected")).toBeTruthy();
});

test("each bulk button counts only the selected rows that allow its action", async () => {
  const both = row();
  const removeOnly = row({ adopt: false });
  const adoptOnly = row({ remove: false });
  const missing = gone();
  await setup(stub([both, removeOnly, adoptOnly, missing]));
  for (const r of [both, removeOnly, adoptOnly, missing]) fireEvent.click(box(r.path));
  // Remove: both, removeOnly and the gone row (Git forgets it); adoptOnly cannot be removed.
  expect(screen.getByRole("button", { name: "Remove 3" })).toBeTruthy();
  // Adopt: both and adoptOnly.
  expect(screen.getByRole("button", { name: "Adopt 2" })).toBeTruthy();
});

test("there is no Move in button because the list holds no adopted trees", async () => {
  await setup(stub([row()]));
  expect(screen.queryByRole("button", { name: /Move in/ })).toBeNull();
});

test("bulk buttons are disabled with nothing selected", async () => {
  await setup(stub([row()]));
  expect((screen.getByRole("button", { name: "Remove 0" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect((screen.getByRole("button", { name: "Adopt 0" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});

test("Remove asks once with the counts and cancelling sends nothing", async () => {
  const proven = merged();
  const dirty = row({ verdict: "has_changes", count: 2 });
  const ahead = row({ verdict: "only_here", count: 1 });
  const missing = gone();
  const lock = locked();
  const api = stub([proven, dirty, ahead, missing, lock]);
  await setup(api);
  for (const r of [proven, dirty, ahead, missing, lock]) fireEvent.click(box(r.path));
  await click("Remove 4");
  const card = within(dialog());
  expect(dialog().getAttribute("aria-label")).toBe("Remove 4 worktrees?");
  expect(
    card.getByText(
      /1 proven merged: folders are removed and VIKI Agent tries to delete the local branches\./,
    ),
  ).toBeTruthy();
  expect(card.getByText(/2 not proven merged: archived for 30 days, branches stay\./)).toBeTruthy();
  expect(card.getByText(/1 gone: Git forgets them\./)).toBeTruthy();
  expect(card.getByText(/1 locked: kept\./)).toBeTruthy();
  await click("Cancel");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(api.remove).not.toHaveBeenCalled();
});

test("a merged row reads Merged as PR #9 when a pull request proves it and Merged (git proof) otherwise", async () => {
  const byPr = merged({ merge: "pr", prNumber: 9 });
  const byGit = merged({ merge: "git" });
  await setup(stub([byPr, byGit]));
  expect(rowOf(byPr.path).getByText("Merged as PR #9")).toBeTruthy();
  expect(rowOf(byGit.path).getByText("Merged (git proof)")).toBeTruthy();
  expect(rowOf(byGit.path).queryByText(/Merged as PR/)).toBeNull();
});

test("a locked row that is proven merged keeps its lock words and adds the merge words on their own line", async () => {
  const lock = locked({ merge: "pr", prNumber: 4 });
  const lockGit = locked({ merge: "git" });
  await setup(stub([lock, lockGit]));
  const mine = rowOf(lock.path);
  expect(mine.getByText("Locked in Git: held by a script")).toBeTruthy();
  expect(mine.getByText("Merged as PR #4")).toBeTruthy();
  expect(rowOf(lockGit.path).getByText("Merged (git proof)")).toBeTruthy();
  expect(mine.getByRole("button", { name: "Unlock and remove" })).toBeTruthy();
});

test("a row whose pull request is open says so and a row without one does not", async () => {
  const open = row({ prOpen: true, prNumber: 12 });
  const plain = row();
  await setup(stub([open, plain]));
  expect(rowOf(open.path).getByText("Pull request #12 is open")).toBeTruthy();
  expect(rowOf(plain.path).queryByText(/Pull request/)).toBeNull();
});

test("Select all picks a merged row without ignored entries and skips one that holds or may hold some", async () => {
  const proven = merged({ merge: "pr", prNumber: 3 });
  const withIgnored = merged({ ignoredCount: 2, ignored: ["dist/"] });
  const unread = merged({ ignoredCount: null });
  const plain = row();
  await setup(stub([proven, withIgnored, unread, plain]));
  await click("Select all proven merged or gone");
  expect(box(proven.path).checked).toBe(true);
  expect(box(withIgnored.path).checked).toBe(false);
  expect(box(unread.path).checked).toBe(false);
  expect(box(plain.path).checked).toBe(false);
  expect(screen.getByText("1 selected")).toBeTruthy();
});

test("the confirm counts proven merged, not proven merged, open pull request, gone and locked rows", async () => {
  const proven = merged();
  const unproven = row();
  const open = row({ prOpen: true, prNumber: 8 });
  const missing = gone();
  const lock = locked();
  await setup(stub([proven, unproven, open, missing, lock]));
  for (const r of [proven, unproven, open, missing, lock]) fireEvent.click(box(r.path));
  await click("Remove 4");
  const card = within(dialog());
  expect(
    card.getByText(
      /1 proven merged: folders are removed and VIKI Agent tries to delete the local branches\./,
    ),
  ).toBeTruthy();
  expect(card.getByText(/1 not proven merged: archived for 30 days, branches stay\./)).toBeTruthy();
  expect(card.getByText(/1 with an open pull request: kept\./)).toBeTruthy();
  expect(card.getByText(/1 gone: Git forgets them\./)).toBeTruthy();
  expect(card.getByText(/1 locked: kept\./)).toBeTruthy();
});

test("a removal kept because its pull request is open says so", async () => {
  const open = row({ prOpen: true, prNumber: 8 });
  const remove = vi.fn().mockResolvedValue({ outcome: "kept", reason: "pr_open" });
  await setup(stub([open], { remove }));
  fireEvent.click(box(open.path));
  await click("Remove 1");
  await click("Remove");
  expect(screen.getByText(`${open.path}: Kept: its pull request is still open.`)).toBeTruthy();
  expect(screen.getByText("Removed 0, archived 0, forgot 0, kept 1.")).toBeTruthy();
});

test("the confirm puts focus on Cancel", async () => {
  const clean = row();
  await setup(stub([clean]));
  fireEvent.click(box(clean.path));
  await click("Remove 1");
  expect(document.activeElement).toBe(within(dialog()).getByRole("button", { name: "Cancel" }));
});

test("confirming Remove runs the rows one at a time, shows progress and reloads at the end", async () => {
  const a = merged();
  const b = merged();
  const first = defer<OutsideRemovalJson>();
  const second = defer<OutsideRemovalJson>();
  const remove = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const api = stub([a, b], { remove });
  const onArchived = vi.fn();
  await setup(api, true, onArchived);
  await click("Select all proven merged or gone");
  await click("Remove 2");
  await click("Remove");
  expect(remove).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenLastCalledWith(
    W,
    {
      policy_revision: 3,
      root_physical_id: "1:2",
      path: a.path,
      head: a.head,
      unlock: false,
      ignoredCount: 0,
    },
    expect.any(AbortSignal),
  );
  expect(screen.getByText("Removing 0 of 2…")).toBeTruthy();
  await act(async () => first.resolve(removed));
  expect(remove).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Removing 1 of 2…")).toBeTruthy();
  expect(api.list).toHaveBeenCalledTimes(1);
  await act(async () => second.resolve({ outcome: "archived", reason: null, ignoredCount: 0 }));
  expect(screen.getByText("Removed 1, archived 1, forgot 0, kept 0.")).toBeTruthy();
  expect(onArchived).toHaveBeenCalledTimes(1);
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(/Removing \d of/)).toBeNull();
});

test("the results list each row with its outcome in words", async () => {
  const a = row();
  const b = row({ verdict: "has_changes", count: 1 });
  const c = gone();
  const remove = vi
    .fn()
    .mockResolvedValueOnce({ outcome: "removed", reason: null })
    .mockResolvedValueOnce({ outcome: "archived", reason: null })
    .mockResolvedValueOnce({ outcome: "forgotten", reason: null });
  const api = stub([a, b, c], { remove });
  await setup(api);
  for (const r of [a, b, c]) fireEvent.click(box(r.path));
  await click("Remove 3");
  await click("Remove");
  const results = within(screen.getByRole("list", { name: "Results" }));
  expect(results.getByText(`${a.path}: Removed.`)).toBeTruthy();
  expect(results.getByText(`${b.path}: Archived for 30 days; its branch stays.`)).toBeTruthy();
  expect(results.getByText(`${c.path}: Git forgot it.`)).toBeTruthy();
});

test("a kept outcome shows its reason", async () => {
  const a = row();
  const remove = vi.fn().mockResolvedValue({ outcome: "kept", reason: "in_use" });
  await setup(stub([a], { remove }));
  fireEvent.click(box(a.path));
  await click("Remove 1");
  await click("Remove");
  expect(
    screen.getByText(`${a.path}: Kept. A program has a file or folder open inside it.`),
  ).toBeTruthy();
  expect(screen.getByText("Removed 0, archived 0, forgot 0, kept 1.")).toBeTruthy();
});

test("a failed row does not stop the others and shows its refusal", async () => {
  const a = merged();
  const b = merged();
  const c = merged();
  const remove = vi
    .fn()
    .mockResolvedValueOnce(removed)
    .mockRejectedValueOnce(new RootsApiError("not_listed"))
    .mockResolvedValueOnce(removed);
  const api = stub([a, b, c], { remove });
  await setup(api);
  await click("Select all proven merged or gone");
  await click("Remove 3");
  await click("Remove");
  expect(remove).toHaveBeenCalledTimes(3);
  const results = within(screen.getByRole("list", { name: "Results" }));
  expect(results.getByText(`${a.path}: Removed.`)).toBeTruthy();
  expect(results.getByText(`${b.path}: Kept. Git no longer lists this worktree.`)).toBeTruthy();
  expect(results.getByText(`${c.path}: Removed.`)).toBeTruthy();
  expect(screen.getByText("Removed 2, archived 0, forgot 0, kept 1.")).toBeTruthy();
  expect(api.list).toHaveBeenCalledTimes(2);
});

test("a removal whose answer was lost is not called kept", async () => {
  const a = row();
  const remove = vi.fn().mockRejectedValue(new Error("aborted"));
  const onArchived = vi.fn();
  await setup(stub([a], { remove }), true, onArchived);
  fireEvent.click(box(a.path));
  await click("Remove 1");
  await click("Remove");
  expect(
    screen.getByText(`${a.path}: The answer did not arrive. The list shows what is there now.`),
  ).toBeTruthy();
  expect(screen.getByText("Removed 0, archived 0, forgot 0, kept 0. No answer: 1.")).toBeTruthy();
  // The server may have archived the tree.
  expect(onArchived).toHaveBeenCalledTimes(1);
});

test("what a bulk Remove did stays on screen when the list cannot be read after it", async () => {
  const a = merged();
  const list = vi
    .fn()
    .mockResolvedValueOnce(listing([a]))
    .mockRejectedValue(new RootsApiError("git_failed"));
  await setup(stub([], { list }));
  fireEvent.click(box(a.path));
  await click("Remove 1");
  await click("Remove");
  expect(screen.getByRole("alert").textContent).toBe("Couldn't read the worktree list.");
  expect(screen.getByText("Removed 1, archived 0, forgot 0, kept 0.")).toBeTruthy();
  expect(screen.getByText(`${a.path}: Removed.`)).toBeTruthy();
});

test("a locked row is never removed by the bulk button", async () => {
  const clean = row();
  const lock = locked();
  const api = stub([clean, lock]);
  await setup(api);
  fireEvent.click(box(clean.path));
  fireEvent.click(box(lock.path));
  expect(screen.getByRole("button", { name: "Remove 1" })).toBeTruthy();
  await click("Remove 1");
  expect(within(dialog()).getByText(/1 locked: kept\./)).toBeTruthy();
  await click("Remove");
  expect(api.remove).toHaveBeenCalledTimes(1);
  expect(api.remove).toHaveBeenCalledWith(
    W,
    expect.objectContaining({ path: clean.path, unlock: false }),
    expect.any(AbortSignal),
  );
});

test("a selected locked row alone leaves Remove at zero", async () => {
  const lock = locked();
  await setup(stub([lock]));
  fireEvent.click(box(lock.path));
  expect((screen.getByRole("button", { name: "Remove 0" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});

test("Unlock and remove sends unlock for that row only", async () => {
  const clean = row();
  const lock = locked();
  const api = stub([clean, lock]);
  await setup(api);
  fireEvent.click(
    within(screen.getByText(lock.path).closest("li") as HTMLElement).getByRole("button", {
      name: "Unlock and remove",
    }),
  );
  await settle();
  expect(api.remove).not.toHaveBeenCalled();
  expect(dialog().getAttribute("aria-label")).toBe(`Unlock and remove ${lock.path}?`);
  fireEvent.click(within(dialog()).getByRole("button", { name: "Unlock and remove" }));
  await settle();
  expect(api.remove).toHaveBeenCalledTimes(1);
  expect(api.remove).toHaveBeenCalledWith(
    W,
    {
      policy_revision: 3,
      root_physical_id: "1:2",
      path: lock.path,
      head: lock.head,
      unlock: true,
      ignoredCount: 0,
    },
    expect.any(AbortSignal),
  );
  expect(api.list).toHaveBeenCalledTimes(2);
});

test("Adopt runs the selected rows one by one and reports each", async () => {
  const a = merged();
  const b = merged();
  const first = defer<unknown>();
  const adopt = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockRejectedValueOnce(new RootsApiError("denied_location"));
  const api = stub([a, b], { adopt });
  await setup(api);
  await click("Select all proven merged or gone");
  await click("Adopt 2");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(adopt).toHaveBeenCalledTimes(1);
  expect(adopt).toHaveBeenLastCalledWith(
    W,
    { policy_revision: 3, root_physical_id: "1:2", path: a.path },
    expect.any(AbortSignal),
  );
  expect(screen.getByText("Adopting 0 of 2…")).toBeTruthy();
  await act(async () => first.resolve({ worktree_id: "new" }));
  const roots = renderHook(() => useRoots()).result.current;
  expect(roots.worktrees.map((made) => made.worktree_id)).toEqual(["new"]);
  const results = within(screen.getByRole("list", { name: "Results" }));
  expect(results.getByText(`${a.path}: Adopted.`)).toBeTruthy();
  expect(
    results.getByText(`${b.path}: Kept. This folder is outside the places VIKI Agent may manage.`),
  ).toBeTruthy();
  expect(screen.getByText("Adopted 1, kept 1.")).toBeTruthy();
  expect(api.list).toHaveBeenCalledTimes(2);
});

test("Remove sends each row's listed ignored count, null when unread, on bulk and on unlock", async () => {
  const some = holding(7, ["a"]);
  const unread = holding(null);
  const lock = locked({ ignoredCount: 2, ignored: ["x"] });
  const api = stub([some, unread, lock]);
  await setup(api);
  fireEvent.click(box(some.path));
  fireEvent.click(box(unread.path));
  await click("Remove 2");
  await click("Remove");
  expect(api.remove).toHaveBeenNthCalledWith(
    1,
    W,
    expect.objectContaining({ path: some.path, ignoredCount: 7 }),
    expect.any(AbortSignal),
  );
  expect(api.remove).toHaveBeenNthCalledWith(
    2,
    W,
    expect.objectContaining({ path: unread.path, ignoredCount: null }),
    expect.any(AbortSignal),
  );
  fireEvent.click(
    within(screen.getByText(lock.path).closest("li") as HTMLElement).getByRole("button", {
      name: "Unlock and remove",
    }),
  );
  await settle();
  fireEvent.click(within(dialog()).getByRole("button", { name: "Unlock and remove" }));
  await settle();
  expect(api.remove).toHaveBeenNthCalledWith(
    3,
    W,
    expect.objectContaining({ path: lock.path, unlock: true, ignoredCount: 2 }),
    expect.any(AbortSignal),
  );
});

test("a kept tree whose ignored files grew says it changed since the list was read", async () => {
  const a = holding(1, ["a"]);
  const remove = vi.fn().mockResolvedValue({ outcome: "kept", reason: "changed", ignoredCount: 4 });
  await setup(stub([a], { remove }));
  fireEvent.click(box(a.path));
  await click("Remove 1");
  await click("Remove");
  expect(
    screen.getByText(`${a.path}: Kept. It changed after the list was read; refresh and try again.`),
  ).toBeTruthy();
});

test("a submodule row says so, offers no action and Select all never picks it", async () => {
  const sub = row({
    verdict: "submodule",
    remove: false,
    adopt: false,
    forget: false,
  });
  const clean = merged();
  await setup(stub([sub, clean]));
  const mine = rowOf(sub.path);
  expect(mine.getByText("Holds a submodule. VIKI Agent leaves it alone.")).toBeTruthy();
  expect(mine.queryAllByRole("button")).toHaveLength(0);
  await click("Select all proven merged or gone");
  expect(box(sub.path).checked).toBe(false);
  expect(box(clean.path).checked).toBe(true);
});

test("an unknown verdict renders without actions", async () => {
  const odd = row({
    class: "unknown",
    verdict: "unknown",
    remove: true,
    adopt: true,
    forget: true,
    unlockNeeded: true,
  });
  await setup(stub([odd, row()]));
  const mine = rowOf(odd.path);
  expect(mine.getByText("Unknown state; no action.")).toBeTruthy();
  expect(mine.queryAllByRole("button")).toHaveLength(0);
  expect(box(odd.path).disabled).toBe(true);
  await click("Select all proven merged or gone");
  expect(box(odd.path).checked).toBe(false);
});

test("paths, branches and lock reasons render as text, never as markup", async () => {
  const evil = locked({
    path: "C:\\x\\<img src=x onerror=alert(1)>",
    branch: "<b>bold</b>",
    lockReason: "<script>alert(1)</script>",
  });
  await setup(stub([evil]));
  expect(screen.getByText("C:\\x\\<img src=x onerror=alert(1)>")).toBeTruthy();
  expect(screen.getByText("<b>bold</b>")).toBeTruthy();
  expect(screen.getByText("Locked in Git: <script>alert(1)</script>")).toBeTruthy();
  expect(document.querySelector("img, script, b")).toBeNull();
});

const ALSO = "Also holds";
const NOT_ARCHIVED = "ignored files or folders that are not archived";

test("a row names its ignored entries, and says how many more there are", async () => {
  const none = holding(0);
  const three = holding(3, [".venv/", "docs/work/", ".env.local"]);
  const eight = holding(8, [".venv/", "docs/work/", "dist/", "node_modules/", ".env"]);
  await setup(stub([none, three, eight]));
  expect(rowOf(none.path).queryByText(/Also holds|not checked/)).toBeNull();
  expect(
    rowOf(three.path).getByText(`${ALSO} 3 ${NOT_ARCHIVED}: .venv/, docs/work/, .env.local`),
  ).toBeTruthy();
  expect(
    rowOf(eight.path).getByText(
      `${ALSO} 8 ${NOT_ARCHIVED}: .venv/, docs/work/, dist/, node_modules/, .env and 3 more`,
    ),
  ).toBeTruthy();
});

test("a row whose ignored files could not be read says so; a gone row says nothing", async () => {
  const unread = holding(null);
  const missing = gone({ ignoredCount: null });
  await setup(stub([unread, missing]));
  expect(rowOf(unread.path).getByText("Ignored files were not checked.")).toBeTruthy();
  expect(rowOf(missing.path).queryByText(/Ignored files were not checked/)).toBeNull();
});

test("ignored names render as text, never as markup", async () => {
  const evil = holding(1, ["<img src=x onerror=alert(1)>/"]);
  await setup(stub([evil]));
  expect(screen.getByText(/<img src=x onerror=alert\(1\)>\//)).toBeTruthy();
  expect(document.querySelector("img")).toBeNull();
});

test("the confirm says git-ignored files are deleted when a selected tree holds some", async () => {
  const a = holding(2, ["dist/"]);
  const b = holding(1, [".env"]);
  const c = row();
  const api = stub([a, b, c]);
  await setup(api);
  for (const r of [a, b, c]) fireEvent.click(box(r.path));
  await click("Remove 3");
  expect(
    within(dialog()).getByText(
      /2 of these hold git-ignored files \(for example build output, local notes\)\. Those files are deleted with the worktree and are not archived\./,
    ),
  ).toBeTruthy();
  expect(within(dialog()).getByRole("button", { name: "Remove" })).toBeTruthy();
  await click("Cancel");
  fireEvent.click(box(b.path));
  await click("Remove 2");
  expect(within(dialog()).getByText(/One of these holds git-ignored files/)).toBeTruthy();
});

test("the confirm has no ignored-files line when no selected tree holds any", async () => {
  const a = row();
  const b = holding(null);
  await setup(stub([a, b]));
  fireEvent.click(box(a.path));
  fireEvent.click(box(b.path));
  await click("Remove 2");
  expect(within(dialog()).queryByText(/git-ignored/)).toBeNull();
});

test("Unlock and remove asks first and names the ignored files it would delete", async () => {
  const lock = locked({ ignoredCount: 4, ignored: [".venv/"] });
  const api = stub([lock]);
  await setup(api);
  await click("Unlock and remove");
  expect(within(dialog()).getByText(/It holds git-ignored files/)).toBeTruthy();
  expect(within(dialog()).getByText(/not archived\./)).toBeTruthy();
  await click("Cancel");
  expect(api.remove).not.toHaveBeenCalled();
});

test("Select all skips trees that hold ignored files or could not be read, but not gone ones", async () => {
  const plain = merged();
  const withIgnored = holding(2, ["dist/"], { verdict: "merged", merge: "git" });
  const unread = holding(null, [], { verdict: "merged", merge: "git" });
  const missing = gone({ ignoredCount: null });
  await setup(stub([plain, withIgnored, unread, missing]));
  await click("Select all proven merged or gone");
  expect(box(plain.path).checked).toBe(true);
  expect(box(missing.path).checked).toBe(true);
  expect(box(withIgnored.path).checked).toBe(false);
  expect(box(unread.path).checked).toBe(false);
  expect(screen.getByText("2 selected")).toBeTruthy();
  // They stay selectable by hand.
  fireEvent.click(box(withIgnored.path));
  expect(box(withIgnored.path).checked).toBe(true);
});

test("a removal that took ignored files with it says how many", async () => {
  const a = row();
  const b = row();
  const c = row();
  const remove = vi
    .fn()
    .mockResolvedValueOnce({ outcome: "removed", reason: null, ignoredCount: 3 })
    .mockResolvedValueOnce({ outcome: "archived", reason: null, ignoredCount: 1 })
    .mockResolvedValueOnce({ outcome: "removed", reason: null, ignoredCount: null });
  await setup(stub([a, b, c], { remove }));
  for (const r of [a, b, c]) fireEvent.click(box(r.path));
  await click("Remove 3");
  await click("Remove");
  const results = within(screen.getByRole("list", { name: "Results" }));
  expect(
    results.getByText(`${a.path}: Removed. 3 ignored files or folders went with it.`),
  ).toBeTruthy();
  expect(
    results.getByText(
      `${b.path}: Archived for 30 days; its branch stays. 1 ignored file or folder went with it.`,
    ),
  ).toBeTruthy();
  expect(results.getByText(`${c.path}: Removed.`)).toBeTruthy();
});

test("a kept tree never claims ignored files went with it", async () => {
  const a = row();
  const remove = vi.fn().mockResolvedValue({ outcome: "kept", reason: "in_use", ignoredCount: 5 });
  await setup(stub([a], { remove }));
  fireEvent.click(box(a.path));
  await click("Remove 1");
  await click("Remove");
  expect(screen.queryByText(/went with it/)).toBeNull();
});

test("the ignored-files words live in the catalog", () => {
  expect({
    select: EN["worktrees.outside.select_clean"],
    hasChats: EN["worktrees.outside.refusal.has_chats"],
  }).toEqual({
    select: "Select all proven merged or gone",
    hasChats:
      "A chat's history is tied to this folder, so moving it would cut the chat off from it.",
  });
});

test("actions are disabled while a run is in progress", async () => {
  const a = row();
  const wait = defer<OutsideRemovalJson>();
  await setup(stub([a, locked()], { remove: vi.fn().mockReturnValue(wait.promise) }));
  fireEvent.click(box(a.path));
  await click("Remove 1");
  await click("Remove");
  expect((screen.getByRole("button", { name: /Adopt/ }) as HTMLButtonElement).disabled).toBe(true);
  expect(
    (screen.getByRole("button", { name: "Unlock and remove" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  await act(async () => wait.resolve(removed));
});

test("the words the list shows live in the catalog", () => {
  expect({
    review: EN["worktrees.outside.review"],
    results: EN["worktrees.outside.results"],
    kept: EN["worktrees.outside.kept"],
    removed: EN["worktrees.outside.removed"],
    archived: EN["worktrees.outside.archived"],
    forgotten: EN["worktrees.outside.forgotten"],
    adopted: EN["worktrees.outside.adopted"],
    adopting: EN["worktrees.outside.adopting"],
    adoptDone: EN["worktrees.outside.adopt_done"],
    other: EN["worktrees.outside.other"],
  }).toEqual({
    review: "Review",
    results: "Results",
    kept: "Kept.",
    removed: "Removed.",
    archived: "Archived for 30 days; its branch stays.",
    forgotten: "Git forgot it.",
    adopted: "Adopted.",
    adopting: "Adopting {done} of {total}…",
    adoptDone: "Adopted {adopted}, kept {kept}.",
    other: "That did not work. Try again.",
  });
});
