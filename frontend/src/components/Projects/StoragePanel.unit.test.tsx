import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { DecisionJson } from "../../clients/code/rootsApi";
import {
  type ReclaimJson,
  type ReclaimPreviewJson,
  StorageApiError,
  type StorageJson,
  type StorageWorktreeJson,
} from "../../clients/code/storageApi";
import { t } from "../../i18n/t";
import type { StorageRead } from "../../state/projects";
import { formatBytes } from "../Data/formatBytes";
import {
  BUDGET_KEY,
  CLEANUP_KEY,
  REREAD_MS,
  StoragePanel,
  type StoragePanelProps,
  type StorageRowName,
} from "./StoragePanel";

afterEach(cleanup);

const GB = 1024 ** 3;
const A = "10000000-0000-4000-8000-000000000001";
const B = "10000000-0000-4000-8000-000000000002";
const C = "10000000-0000-4000-8000-000000000003";
const BOT = "10000000-0000-4000-8000-000000000004";
const GONE = "10000000-0000-4000-8000-000000000005";
const TOKEN_A = "A".repeat(43);
const TOKEN_B = "B".repeat(43);

const names = new Map<string, StorageRowName>([
  [A, { project: "app", name: "dark-mode" }],
  [B, { project: "app", name: "fix-login" }],
  [C, { project: "site", name: "seo-pass" }],
  [BOT, { project: "app", name: "bot-copy" }],
]);

function row(id: string, over: Partial<StorageWorktreeJson> = {}): StorageWorktreeJson {
  return {
    worktree_id: id,
    workspace_id: "app",
    in_home: true,
    tree_bytes: 2 * GB,
    scratch_bytes: 300 * 1024 ** 2,
    measured_at: "2026-12-05T10:00:00.000Z",
    state: "measured",
    ...over,
  };
}

function report(over: Partial<StorageJson> = {}, home: Partial<StorageJson["work_home"]> = {}) {
  const base: StorageJson = {
    measured_at: "2026-12-05T10:00:00.000Z",
    measuring: false,
    work_home: {
      bytes: 14 * GB,
      complete: true,
      free_bytes: 61 * GB,
      floor_bytes: 5 * GB,
      budget_bytes: 20 * GB,
      over_budget: false,
      ...home,
    },
    session_temp: { bytes: 120 * 1024 ** 2, folders: 3 },
    worktrees: [row(A), row(B, { tree_bytes: 800 * 1024 ** 2, scratch_bytes: null })],
  };
  return { ...base, ...over };
}

const ok = (data: StorageJson): StorageRead => ({ status: "ok", data });

function decision(id: string, over: Partial<DecisionJson> = {}): DecisionJson {
  return {
    worktree_id: id,
    action: "keep",
    reason: "live",
    idle_since: null,
    eligible_at: null,
    bytes: null,
    ...over,
  };
}

function preview(over: Partial<ReclaimPreviewJson> = {}): ReclaimPreviewJson {
  return {
    token: TOKEN_A,
    expires_at: "2026-12-05T10:10:00.000Z",
    bytes: 3_328_599_654,
    worktrees: [
      {
        worktree_id: A,
        workspace_id: "app",
        bytes: 2_100_000_000,
        entries: [
          { name: "node_modules/", bytes: 1_900_000_000 },
          { name: "dist/", bytes: 200_000_000 },
        ],
        more: 0,
      },
      {
        worktree_id: C,
        workspace_id: "site",
        bytes: 1_228_599_654,
        entries: [{ name: ".next/", bytes: 1_228_599_654 }],
        more: 0,
      },
    ],
    skipped: [],
    ...over,
  };
}

function reclaimed(over: Partial<ReclaimJson> = {}): ReclaimJson {
  return {
    bytes: 3_328_599_654,
    worktrees: [
      { worktree_id: A, outcome: "reclaimed", bytes: 2_100_000_000, deleted: 2, left: 0 },
      { worktree_id: C, outcome: "reclaimed", bytes: 1_228_599_654, deleted: 1, left: 0 },
    ],
    ...over,
  };
}

function manualTimers() {
  let next = 1;
  const pending = new Map<number, () => void>();
  const delays: number[] = [];
  return {
    timers: {
      set: (callback: () => void, ms: number) => {
        const handle = next++;
        delays.push(ms);
        pending.set(handle, callback);
        return handle;
      },
      clear: (handle: number) => {
        pending.delete(handle);
      },
    },
    delays,
    pending: () => pending.size,
    fire() {
      const first = [...pending][0];
      if (!first) throw new Error("no timer is waiting");
      pending.delete(first[0]);
      first[1]();
    },
  };
}

function setup(over: Partial<StoragePanelProps> = {}) {
  const patchSettings = vi.fn(async (_changes: Record<string, unknown>) => undefined);
  const api = {
    preview: vi.fn(async (_signal?: AbortSignal) => preview()),
    reclaim: vi.fn(async (_token: string, _signal?: AbortSignal) => reclaimed()),
  };
  const onChanged = vi.fn();
  const clock = manualTimers();
  const props: StoragePanelProps = {
    storage: ok(report()),
    decisions: new Map(),
    names,
    cleanupOn: true,
    budgetGb: 20,
    canEdit: true,
    patchSettings,
    api,
    onChanged,
    timers: clock.timers,
    ...over,
  };
  const view = render(<StoragePanel {...props} />);
  return { ...view, props, patchSettings, api, onChanged, clock };
}

const reclaimButton = () => screen.getByRole("button", { name: t("projects.storage.reclaim") });
const budgetBox = () => screen.getByLabelText<HTMLInputElement>("Work home budget (GB)");

async function openConfirm() {
  fireEvent.click(reclaimButton());
  return screen.findByRole("alertdialog");
}

describe("the header", () => {
  test("shows the size against the budget, the free space and the floor", () => {
    setup();
    expect(
      screen.getByText(
        `Work home: ${formatBytes(14 * GB)} of ${formatBytes(20 * GB)} budget · ${formatBytes(61 * GB)} free`,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(`New worktrees are refused under ${formatBytes(5 * GB)} free.`),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("with no budget it leaves the budget out", () => {
    setup({ storage: ok(report({}, { budget_bytes: null })), budgetGb: null });
    expect(
      screen.getByText(`Work home: ${formatBytes(14 * GB)} · ${formatBytes(61 * GB)} free`),
    ).toBeTruthy();
  });

  test("says at least while a row is not measured, with and without a budget", () => {
    const view = setup({ storage: ok(report({}, { complete: false })) });
    expect(
      screen.getByText(
        `Work home: at least ${formatBytes(14 * GB)} of ${formatBytes(20 * GB)} budget · ${formatBytes(61 * GB)} free`,
      ),
    ).toBeTruthy();
    view.unmount();
    setup({ storage: ok(report({}, { complete: false, budget_bytes: null })), budgetGb: null });
    expect(
      screen.getByText(
        `Work home: at least ${formatBytes(14 * GB)} · ${formatBytes(61 * GB)} free`,
      ),
    ).toBeTruthy();
  });

  test("warns by how far the work home is over its budget", () => {
    setup({
      storage: ok(report({}, { bytes: 23 * GB, over_budget: true })),
    });
    expect(screen.getByRole("alert").textContent).toBe(
      `The work home is over its budget by ${formatBytes(3 * GB)}.`,
    );
  });

  test("shows a dash for sizes the server could not give", () => {
    setup({ storage: ok(report({}, { bytes: null, free_bytes: null, budget_bytes: null })) });
    expect(screen.getByText("Work home: — · — free")).toBeTruthy();
  });
});

describe("the rows", () => {
  test("lists the work home's worktrees with size, scratch, idle since and what cleanup does", () => {
    const idle = "2026-12-02T10:00:00.000Z";
    setup({
      decisions: new Map([
        [A, decision(A, { action: "remove", reason: "merged", idle_since: idle })],
        [B, decision(B, { action: "keep", reason: "live" })],
      ]),
    });
    const [, first, second] = screen.getAllByRole("row");
    expect(first).toBeTruthy();
    const a = within(first as HTMLElement);
    expect(a.getByText("app › dark-mode")).toBeTruthy();
    expect(a.getByText(formatBytes(2 * GB))).toBeTruthy();
    expect(a.getByText(formatBytes(300 * 1024 ** 2))).toBeTruthy();
    expect(a.getByText(new Date(idle).toLocaleDateString())).toBeTruthy();
    expect(
      a.getByText("Will be removed · No changes, and its work is proven merged."),
    ).toBeTruthy();
    const b = within(second as HTMLElement);
    expect(b.getByText("app › fix-login")).toBeTruthy();
    expect(b.getByText(formatBytes(800 * 1024 ** 2))).toBeTruthy();
    expect(b.getByText("Stays · A session, check or preview is using it.")).toBeTruthy();
    // No scratch figure and no idle time: dashes, not zeros.
    expect(b.getAllByText("—").length).toBe(2);
  });

  test("a row that is not measured yet shows dashes", () => {
    setup({
      storage: ok(
        report({
          worktrees: [
            row(A, { tree_bytes: null, scratch_bytes: null, measured_at: null, state: "pending" }),
          ],
        }),
      ),
    });
    const cells = within(screen.getAllByRole("row")[1] as HTMLElement).getAllByRole("cell");
    expect(cells.map((cell) => cell.textContent)).toEqual(["—", "—", "—", "—"]);
  });

  test("leaves out a tree outside the work home and one the window has no name for", () => {
    setup({
      storage: ok(report({ worktrees: [row(A), row(BOT, { in_home: false }), row(GONE)] })),
    });
    expect(screen.getAllByRole("row").length).toBe(2);
    expect(screen.queryByText("app › bot-copy")).toBeNull();
  });

  test("the rules carry live counts from the cleanup plan", () => {
    setup({
      decisions: new Map([
        [A, decision(A, { action: "remove", reason: "merged" })],
        [B, decision(B, { action: "remove", reason: "merged" })],
        [C, decision(C, { action: "archive", reason: "dirty" })],
        [BOT, decision(BOT)],
      ]),
    });
    const rules = screen.getAllByRole("listitem");
    expect(rules[0]?.textContent).toContain(
      "Removed, usually within about 10 minutes, with ignored files and scratch: clean, proven merged, nothing using it",
    );
    expect(rules[0]?.textContent).toContain("matches 2 now");
    expect(rules[1]?.textContent).toContain("matches 1 now");
    expect(rules[2]?.textContent).toContain("Always kept:");
  });

  test("shows the temporary files of running chats", () => {
    setup();
    expect(
      screen.getByText(`Temporary files of running chats: ${formatBytes(120 * 1024 ** 2)}`),
    ).toBeTruthy();
  });
});

describe("the empty and error words", () => {
  test("says the work home is empty when no row is listed", () => {
    setup({ storage: ok(report({ worktrees: [] })) });
    expect(screen.getByText("Nothing in the work home yet.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  test("says nothing about rows before the first read answers", () => {
    setup({ storage: { status: "unread", data: null } });
    expect(screen.queryByText("Nothing in the work home yet.")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("a failed read says when it last measured and keeps the last rows", () => {
    setup({ storage: { status: "failed", data: report() } });
    expect(screen.getByRole("alert").textContent).toBe(
      `Sizes could not be measured. Last measured ${new Date("2026-12-05T10:00:00.000Z").toLocaleDateString()}.`,
    );
    expect(screen.getByText("app › dark-mode")).toBeTruthy();
    expect(screen.queryByText("Nothing in the work home yet.")).toBeNull();
  });

  test("a failed read with nothing held says so with a dash", () => {
    setup({ storage: { status: "failed", data: null } });
    expect(screen.getByRole("alert").textContent).toBe(
      "Sizes could not be measured. Last measured —.",
    );
  });
});

describe("the cleanup switch and the budget", () => {
  test("the switch patches workbench.worktree_cleanup to the opposite value", async () => {
    const { patchSettings } = setup({ cleanupOn: true });
    fireEvent.click(screen.getByRole("checkbox", { name: t("projects.storage.cleanup_switch") }));
    await waitFor(() => expect(patchSettings).toHaveBeenCalledTimes(1));
    expect(patchSettings).toHaveBeenCalledWith({ [CLEANUP_KEY]: false });
  });

  test("an off switch turns on", async () => {
    const { patchSettings } = setup({ cleanupOn: false });
    const box = screen.getByRole("checkbox", { name: t("projects.storage.cleanup_switch") });
    expect((box as HTMLInputElement).checked).toBe(false);
    fireEvent.click(box);
    await waitFor(() => expect(patchSettings).toHaveBeenCalledWith({ [CLEANUP_KEY]: true }));
  });

  test("Enter in the Budget field patches code.storage_budget_gb with a whole number", async () => {
    const { patchSettings } = setup({ budgetGb: 20 });
    expect(budgetBox().value).toBe("20");
    fireEvent.change(budgetBox(), { target: { value: "30" } });
    fireEvent.submit(budgetBox().closest("form") as HTMLFormElement);
    await waitFor(() => expect(patchSettings).toHaveBeenCalledTimes(1));
    expect(patchSettings).toHaveBeenCalledWith({ [BUDGET_KEY]: 30 });
  });

  test("leaving the field commits it, and an unchanged value sends nothing", async () => {
    const { patchSettings } = setup({ budgetGb: 20 });
    fireEvent.blur(budgetBox());
    expect(patchSettings).not.toHaveBeenCalled();
    fireEvent.change(budgetBox(), { target: { value: "25" } });
    fireEvent.blur(budgetBox());
    await waitFor(() => expect(patchSettings).toHaveBeenCalledWith({ [BUDGET_KEY]: 25 }));
  });

  test("the switch still takes a press that leaves the Budget field while it saves", async () => {
    const patchSettings = vi.fn(
      (_changes: Record<string, unknown>) => new Promise<undefined>(() => {}),
    );
    setup({ budgetGb: 20, cleanupOn: true, patchSettings });
    fireEvent.change(budgetBox(), { target: { value: "25" } });
    fireEvent.blur(budgetBox());
    fireEvent.click(screen.getByRole("checkbox", { name: t("projects.storage.cleanup_switch") }));
    expect(patchSettings.mock.calls).toEqual([[{ [BUDGET_KEY]: 25 }], [{ [CLEANUP_KEY]: false }]]);
  });

  test("an empty field clears the budget", async () => {
    const { patchSettings } = setup({ budgetGb: 20 });
    fireEvent.change(budgetBox(), { target: { value: "" } });
    fireEvent.submit(budgetBox().closest("form") as HTMLFormElement);
    await waitFor(() => expect(patchSettings).toHaveBeenCalledWith({ [BUDGET_KEY]: null }));
  });

  test("half-typed text in the Budget field keeps the saved budget", () => {
    const { patchSettings } = setup({ budgetGb: 50 });
    const box = budgetBox();
    // jsdom never sets it: a number box holding "5e" reads as empty with this flag on.
    Object.defineProperty(box, "validity", { value: { badInput: true } });
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.blur(box);
    expect(patchSettings).not.toHaveBeenCalled();
    expect(box.value).toBe("50");
  });

  test.each(["0", "10001", "2.5", "-3", "1e2"])("%s is put back, not sent", (value) => {
    const { patchSettings } = setup({ budgetGb: 20 });
    fireEvent.change(budgetBox(), { target: { value } });
    fireEvent.submit(budgetBox().closest("form") as HTMLFormElement);
    expect(patchSettings).not.toHaveBeenCalled();
    expect(budgetBox().value).toBe("20");
  });

  test("both are disabled when the settings cannot be written", () => {
    setup({ canEdit: false });
    expect(
      (
        screen.getByRole("checkbox", {
          name: t("projects.storage.cleanup_switch"),
        }) as HTMLInputElement
      ).disabled,
    ).toBe(true);
    expect(budgetBox().disabled).toBe(true);
  });

  test("a refused patch says so", async () => {
    setup({
      patchSettings: vi.fn(async () => {
        throw new Error("refused");
      }),
    });
    fireEvent.click(screen.getByRole("checkbox", { name: t("projects.storage.cleanup_switch") }));
    expect((await screen.findByRole("alert")).textContent).toBe(t("projects.refusal.generic"));
  });
});

describe("Reclaim build output", () => {
  test("previews, shows the preview's own numbers and entries, then sends its token", async () => {
    const { api, onChanged } = setup();
    const dialog = await openConfirm();
    expect(api.preview).toHaveBeenCalledTimes(1);
    expect(api.reclaim).not.toHaveBeenCalled();
    const text = dialog.textContent ?? "";
    expect(text).toContain(
      `Delete ${formatBytes(3_328_599_654)} of build output and caches in 2 worktrees? Other ignored folders and files, and files named in .worktreeinclude, are kept.`,
    );
    expect(text).toContain(`app › dark-mode · ${formatBytes(2_100_000_000)}`);
    expect(text).toContain(`node_modules/ · ${formatBytes(1_900_000_000)}`);
    expect(text).toContain(`dist/ · ${formatBytes(200_000_000)}`);
    expect(text).toContain(`site › seo-pass · ${formatBytes(1_228_599_654)}`);
    expect(text).toContain(`.next/ · ${formatBytes(1_228_599_654)}`);
    // The sizes the table holds are not what the confirm is about.
    expect(text).not.toContain(formatBytes(14 * GB));
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(api.reclaim).toHaveBeenCalledTimes(1));
    expect(api.reclaim.mock.calls[0]?.[0]).toBe(TOKEN_A);
    expect(
      await screen.findByText(`Reclaimed ${formatBytes(3_328_599_654)} in 2 worktrees.`),
    ).toBeTruthy();
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("the confirm's button is the panel's own Delete", async () => {
    setup();
    const dialog = await openConfirm();
    const button = within(dialog).getByRole("button", {
      name: t("projects.storage.reclaim_delete"),
    });
    expect(button.textContent).toBe("Delete");
  });

  test("a tree with more folders than listed says how many more under its entries", async () => {
    const { api } = setup();
    api.preview.mockResolvedValueOnce(
      preview({
        worktrees: [
          {
            worktree_id: A,
            workspace_id: "app",
            bytes: 2_100_000_000,
            entries: [{ name: "node_modules/", bytes: 1_900_000_000 }],
            more: 3,
          },
          {
            worktree_id: C,
            workspace_id: "site",
            bytes: 1_228_599_654,
            entries: [{ name: ".next/", bytes: 1_228_599_654 }],
            more: 0,
          },
        ],
      }),
    );
    const dialog = await openConfirm();
    const items = [...dialog.querySelectorAll("li")].map((item) => item.textContent);
    expect(items).toEqual([
      `node_modules/ · ${formatBytes(1_900_000_000)}`,
      "and 3 more folders",
      `.next/ · ${formatBytes(1_228_599_654)}`,
    ]);
  });

  test("one more folder is counted in the singular", async () => {
    const { api } = setup();
    api.preview.mockResolvedValueOnce(
      preview({
        worktrees: [
          {
            worktree_id: A,
            workspace_id: "app",
            bytes: 2_100_000_000,
            entries: [{ name: "node_modules/", bytes: 1_900_000_000 }],
            more: 1,
          },
        ],
      }),
    );
    const dialog = await openConfirm();
    expect(within(dialog).getByText("and 1 more folder")).toBeTruthy();
  });

  test("sends the token of the preview on screen, not an earlier one", async () => {
    const { api } = setup();
    api.preview.mockResolvedValueOnce(preview({ token: TOKEN_A })).mockResolvedValueOnce(
      preview({
        token: TOKEN_B,
        bytes: 500_000_000,
        worktrees: [
          {
            worktree_id: B,
            workspace_id: "app",
            bytes: 500_000_000,
            entries: [{ name: "build/", bytes: 500_000_000 }],
            more: 0,
          },
        ],
      }),
    );
    const first = await openConfirm();
    fireEvent.click(within(first).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const second = await openConfirm();
    expect(second.textContent).toContain(
      `Delete ${formatBytes(500_000_000)} of build output and caches in 1 worktree?`,
    );
    expect(second.textContent).not.toContain("node_modules/");
    fireEvent.click(within(second).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(api.reclaim).toHaveBeenCalledTimes(1));
    expect(api.reclaim.mock.calls[0]?.[0]).toBe(TOKEN_B);
  });

  test("a re-render with a newer read does not change what the confirm shows or sends", async () => {
    const { api, rerender, props } = setup();
    const dialog = await openConfirm();
    const before = dialog.textContent;
    rerender(
      <StoragePanel
        {...props}
        storage={ok(report({ worktrees: [row(C, { tree_bytes: 9 * GB })] }, { bytes: 9 * GB }))}
      />,
    );
    const now = screen.getByRole("alertdialog");
    expect(now.textContent).toBe(before);
    fireEvent.click(within(now).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(api.reclaim).toHaveBeenCalledTimes(1));
    expect(api.reclaim.mock.calls[0]?.[0]).toBe(TOKEN_A);
  });

  test("Cancel sends nothing and leaves the sizes alone", async () => {
    const { api, onChanged } = setup();
    const dialog = await openConfirm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(api.reclaim).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  test("an expired preview says to preview again, and the next preview's token is the one sent", async () => {
    const { api, onChanged } = setup();
    api.reclaim.mockRejectedValueOnce(new StorageApiError("reclaim_expired"));
    api.preview
      .mockResolvedValueOnce(preview({ token: TOKEN_A }))
      .mockResolvedValueOnce(preview({ token: TOKEN_B }));
    const first = await openConfirm();
    fireEvent.click(within(first).getByRole("button", { name: "Delete" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("This preview has expired. Preview again.");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onChanged).not.toHaveBeenCalled();
    const second = await openConfirm();
    expect(screen.queryByText("This preview has expired. Preview again.")).toBeNull();
    fireEvent.click(within(second).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(api.reclaim).toHaveBeenCalledTimes(2));
    expect(api.reclaim.mock.calls.map((call) => call[0])).toEqual([TOKEN_A, TOKEN_B]);
  });

  test("another reclaim running shows its own refusal", async () => {
    const { api } = setup();
    api.preview.mockRejectedValueOnce(new StorageApiError("reclaim_busy"));
    fireEvent.click(reclaimButton());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Storage is already being checked or reclaimed.",
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("a preview with nothing to reclaim says so and opens no confirm", async () => {
    const { api } = setup();
    api.preview.mockResolvedValueOnce(
      preview({ token: null, expires_at: null, bytes: 0, worktrees: [] }),
    );
    fireEvent.click(reclaimButton());
    expect(await screen.findByText("No build output or caches to reclaim.")).toBeTruthy();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.reclaim).not.toHaveBeenCalled();
  });

  test("a preview that only skipped worktrees says nothing was reclaimed, and why", async () => {
    const { api } = setup();
    api.preview.mockResolvedValueOnce(
      preview({
        token: null,
        expires_at: null,
        bytes: 0,
        worktrees: [],
        skipped: [{ worktree_id: B, reason: "include_unreadable" }],
      }),
    );
    fireEvent.click(reclaimButton());
    expect(
      await screen.findByText("Nothing was reclaimed. These worktrees were skipped:"),
    ).toBeTruthy();
    expect(
      screen.getByText("app › fix-login: The .worktreeinclude file could not be read."),
    ).toBeTruthy();
    expect(screen.queryByText("No build output or caches to reclaim.")).toBeNull();
  });

  test("skipped trees are a section of the confirm itself, with a reason each", async () => {
    const { api } = setup();
    api.preview.mockResolvedValueOnce(
      preview({
        skipped: [
          { worktree_id: B, reason: "include_unreadable" },
          { worktree_id: BOT, reason: "recent" },
          { worktree_id: GONE, reason: "unknown" },
          { worktree_id: C, reason: "outside_home" },
        ],
      }),
    );
    const dialog = await openConfirm();
    expect(within(dialog).getByText("Skipped")).toBeTruthy();
    const items = [...dialog.querySelectorAll("li")].map((item) => item.textContent);
    expect(items).toContain("app › fix-login: The .worktreeinclude file could not be read.");
    expect(items).toContain("app › bot-copy: Changed recently.");
    // A state VIKI could not read and a tree outside the work home are told apart.
    expect(items).toContain("Worktree 3: VIKI couldn't read its state.");
    expect(items).toContain("site › seo-pass: Not in the work home.");
    const list = within(dialog).getByText("app › bot-copy: Changed recently.").closest("ul");
    // The dialog's description names the list, so a screen reader reaches it.
    expect(dialog.getAttribute("aria-describedby")).toContain(list?.id ?? "no list");
    expect(screen.queryByText(/eligible from/)).toBeNull();
  });

  test("a confirm with no skipped trees has no Skipped section", async () => {
    setup();
    const dialog = await openConfirm();
    expect(within(dialog).queryByText("Skipped")).toBeNull();
  });

  test("one tree reads as 1 worktree in the confirm and the result", async () => {
    const { api } = setup();
    api.preview.mockResolvedValueOnce(
      preview({ bytes: 500_000_000, worktrees: [preview().worktrees[0]].filter((tree) => !!tree) }),
    );
    api.reclaim.mockResolvedValueOnce(
      reclaimed({
        bytes: 500_000_000,
        worktrees: [
          { worktree_id: A, outcome: "reclaimed", bytes: 500_000_000, deleted: 1, left: 0 },
        ],
      }),
    );
    const dialog = await openConfirm();
    expect(dialog.textContent).toContain(
      `${formatBytes(500_000_000)} of build output and caches in 1 worktree?`,
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(
      await screen.findByText(`Reclaimed ${formatBytes(500_000_000)} in 1 worktree.`),
    ).toBeTruthy();
  });

  test("the hint names build output and caches, and what stays", () => {
    setup();
    expect(
      screen.getByText(
        "Deletes build output and caches, such as node_modules, dist, __pycache__ and .venv, in idle worktrees. Other ignored folders, such as notes or editor settings, and ignored files such as .env stay.",
      ),
    ).toBeTruthy();
  });

  test("a result with a skipped or partial tree names how many were skipped", async () => {
    const { api } = setup();
    api.reclaim.mockResolvedValueOnce(
      reclaimed({
        bytes: 2_000_000_000,
        worktrees: [
          { worktree_id: A, outcome: "reclaimed", bytes: 2_000_000_000, deleted: 2, left: 0 },
          { worktree_id: C, outcome: "skipped", reason: "live", bytes: 0, deleted: 0, left: 0 },
        ],
      }),
    );
    const dialog = await openConfirm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(
      await screen.findByText(`Reclaimed ${formatBytes(2_000_000_000)} in 1 worktree. 1 skipped.`),
    ).toBeTruthy();
  });

  test("a partial tree says folders were left, from the server's counts", async () => {
    const { api } = setup();
    api.reclaim.mockResolvedValueOnce(
      reclaimed({
        bytes: 2_000_000_000,
        worktrees: [
          { worktree_id: A, outcome: "partial", bytes: 1_000_000_000, deleted: 1, left: 2 },
          { worktree_id: C, outcome: "partial", bytes: 1_000_000_000, deleted: 1, left: 1 },
        ],
      }),
    );
    const dialog = await openConfirm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    const line = await screen.findByRole("status");
    await waitFor(() =>
      expect(line.textContent).toBe(
        `Reclaimed ${formatBytes(2_000_000_000)} in 2 worktrees. 3 folders could not be deleted and were left.`,
      ),
    );
  });

  test("one folder left reads in the singular", async () => {
    const { api } = setup();
    api.reclaim.mockResolvedValueOnce(
      reclaimed({
        bytes: 1_000_000_000,
        worktrees: [
          { worktree_id: A, outcome: "partial", bytes: 1_000_000_000, deleted: 1, left: 1 },
        ],
      }),
    );
    const dialog = await openConfirm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(
      await screen.findByText(
        `Reclaimed ${formatBytes(1_000_000_000)} in 1 worktree. 1 folder could not be deleted and was left.`,
      ),
    ).toBeTruthy();
  });

  test.each([
    ["the client's own timeout", new StorageApiError("timed_out")],
    ["a network failure", new TypeError("Failed to fetch")],
    ["an answer the client could not read", new StorageApiError("unavailable")],
  ])("%s says no answer came and reads the sizes again", async (_name, failure) => {
    const { api, onChanged } = setup();
    api.reclaim.mockRejectedValueOnce(failure);
    const dialog = await openConfirm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "No answer came. Some folders may already be deleted. Reading the sizes again.",
    );
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  test("a busy answer at Delete keeps its own words and reads nothing", async () => {
    const { api, onChanged } = setup();
    api.reclaim.mockRejectedValueOnce(new StorageApiError("reclaim_busy"));
    const dialog = await openConfirm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Storage is already being checked or reclaimed.",
    );
    expect(onChanged).not.toHaveBeenCalled();
  });

  test("an invalid_body answer at Delete reads nothing", async () => {
    const { api, onChanged } = setup();
    api.reclaim.mockRejectedValueOnce(new StorageApiError("invalid_body"));
    const dialog = await openConfirm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "That request was not valid. Try again.",
    );
    expect(onChanged).not.toHaveBeenCalled();
  });

  test("a reclaim that settles after the panel closed still reads the sizes again", async () => {
    const { api, onChanged, unmount } = setup();
    let finish: (done: ReclaimJson) => void = () => {};
    api.reclaim.mockImplementationOnce(
      () => new Promise<ReclaimJson>((resolve) => (finish = resolve)),
    );
    const dialog = await openConfirm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(api.reclaim).toHaveBeenCalledTimes(1));
    // The unmount must not cancel a delete the server keeps running.
    expect(api.reclaim.mock.calls[0]?.[1]).toBeUndefined();
    unmount();
    expect(onChanged).not.toHaveBeenCalled();
    await act(async () => finish(reclaimed()));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  test("a reclaim that fails after the panel closed still reads the sizes again", async () => {
    const { api, onChanged, unmount } = setup();
    let fail: (error: unknown) => void = () => {};
    api.reclaim.mockImplementationOnce(
      () => new Promise<ReclaimJson>((_resolve, reject) => (fail = reject)),
    );
    const dialog = await openConfirm();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(api.reclaim).toHaveBeenCalledTimes(1));
    unmount();
    await act(async () => fail(new StorageApiError("timed_out")));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  test("the button cannot start a second preview while one runs", async () => {
    const { api } = setup();
    let finish: (plan: ReclaimPreviewJson) => void = () => {};
    api.preview.mockImplementationOnce(
      () => new Promise<ReclaimPreviewJson>((resolve) => (finish = resolve)),
    );
    fireEvent.click(reclaimButton());
    const busy = screen.getByRole("button", { name: t("worktrees.checking") }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    fireEvent.click(busy);
    expect(api.preview).toHaveBeenCalledTimes(1);
    await act(async () => finish(preview()));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });
});

describe("while the server is measuring", () => {
  test("it reads again every 5 s and stops when the panel closes", () => {
    const { clock, onChanged, unmount } = setup({ storage: ok(report({ measuring: true })) });
    expect(clock.delays).toEqual([REREAD_MS]);
    expect(REREAD_MS).toBe(5000);
    expect(onChanged).not.toHaveBeenCalled();
    clock.fire();
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(clock.pending()).toBe(1);
    clock.fire();
    expect(onChanged).toHaveBeenCalledTimes(2);
    unmount();
    expect(clock.pending()).toBe(0);
  });

  test("it stops once a read says the measuring is done", () => {
    const { clock, rerender, props } = setup({ storage: ok(report({ measuring: true })) });
    expect(clock.pending()).toBe(1);
    rerender(<StoragePanel {...props} storage={ok(report({ measuring: false }))} />);
    expect(clock.pending()).toBe(0);
  });

  test("it starts no timer when nothing is measuring", () => {
    const { clock } = setup();
    expect(clock.delays).toEqual([]);
    expect(clock.pending()).toBe(0);
  });
});
