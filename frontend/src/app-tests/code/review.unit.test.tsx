/**
 * The review client as App wires it: a worktree's page in Projects opens on Changes (Review), which
 * reads that worktree through the `reviewApi` it is given, and Review's links go out as `open.url`.
 * Without a review client the worktree has no page. The review API client and Review have their
 * own suites.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, sessionRow } from "../../accept/m3b/fakes";
import type { CodeApi } from "../../clients/code/codeApi";
import type { ReviewApi, ReviewJson } from "../../clients/code/reviewApi";
import {
  type RootsApi,
  RootsApiError,
  type SessionRootJson,
  type WorktreeJson,
} from "../../clients/code/rootsApi";
import { resetRoots } from "../../state/sessionRoots";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  FAKE_WORKSPACE_ID,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";

const CODE_ID = "55555555-5555-4555-8555-555555555555";
const WORKTREE_ID = "77777777-7777-4777-8777-777777777777";
const TREE_SESSION = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AT = "2026-12-04T00:00:00Z";

beforeEach(() => {
  window.sessionStorage.clear();
  resetRoots();
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  resetRoots();
});

const pending = () => new Promise<never>(() => {});
const codeApi: CodeApi = {
  tree: pending,
  file: pending,
  search: pending,
  changes: pending,
  diff: pending,
  save: pending,
};
const reviewJson = (over: Partial<ReviewJson> = {}): ReviewJson => ({
  workspace_id: CODE_ID,
  worktree_id: WORKTREE_ID,
  branch: "viki/fix-login",
  head_oid: "1".repeat(40),
  in_progress: false,
  entries: [{ path: "src/login.ts", change: "modified", kind: "text", digest: "d".repeat(64) }],
  truncated: false,
  remote: null,
  remote_state: "none",
  remote_oid: null,
  pull_request_url: null,
  integration: null,
  ...over,
});

const worktree: WorktreeJson = {
  worktree_id: WORKTREE_ID,
  workspace_id: CODE_ID,
  branch: "viki/fix-login",
  base_oid: "a".repeat(40),
  path: "C:/home/me/work/app/fix-login",
  state: "ready",
  created_at: AT,
  updated_at: AT,
  origin: "ui",
  name: "fix-login",
  purpose: "",
  pinned: false,
  card: null,
};
const SEEDED: SessionRootJson[] = [
  { session_id: TREE_SESSION, workspace_id: CODE_ID, worktree_id: WORKTREE_ID },
];

function rootsApi(): RootsApi {
  return {
    roots: async () => ({ roots: [...SEEDED], truncated: false }),
    worktrees: async () => ({ worktrees: [worktree], truncated: false }),
    record: vi.fn(async (root: SessionRootJson) => root) as RootsApi["record"],
    create: vi.fn(),
    done: vi.fn(),
    remove: vi.fn(),
    archives: vi.fn(async () => ({ enabled: false, archives: [] })),
    cleanup: vi.fn(async () => {
      throw new RootsApiError("unavailable");
    }),
    restore: vi.fn(async () => {
      throw new RootsApiError("unavailable");
    }),
  };
}

function shellApi() {
  const vault = workspaceFixture();
  const code = workspaceFixture({
    workspace_id: CODE_ID,
    kind: "code",
    name: "app",
    root: "C:/code/app",
    root_physical_id: "12:34",
  });
  return fakeShellApi({
    settings: settingsFixture({ "onboarding.completed": true }),
    capabilities: capabilitiesFixture({
      workspace: {
        active: {
          id: FAKE_WORKSPACE_ID,
          name: vault.name,
          kind: "vault",
          policy: "ordinary",
          source: "created",
          layout: "unknown",
          aliased: false,
          root_available: true,
        },
        chat_only: false,
        selected_id: FAKE_WORKSPACE_ID,
      },
    }),
    workspaces: {
      ...listingFixture([vault, code]),
      active_id: FAKE_WORKSPACE_ID,
      selected_id: FAKE_WORKSPACE_ID,
      selected_by: "registration",
      chat_only: false,
    },
  });
}

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}

async function click(element: Element) {
  await act(async () => {
    fireEvent.click(element);
  });
  await settled();
}

async function openWorktreePage(over: Partial<AppProps> = {}) {
  const fake = fakeViki();
  render(
    <App
      viki={fake.viki}
      rest={fakeRest({ sessions: [sessionRow({ session_id: TREE_SESSION, title: "Tree chat" })] })}
      durable={fakeDurable()}
      shell={shellApi()}
      codeApi={codeApi}
      rootsApi={rootsApi()}
      {...over}
    />,
  );
  act(() => fake.socket.open());
  await settled();
  await click(
    within(screen.getByRole("navigation", { name: "Destinations" })).getByRole("button", {
      name: "Projects",
    }),
  );
  await click(
    within(screen.getByRole("navigation", { name: "Projects" })).getByRole("button", {
      name: "fix-login",
    }),
  );
  return fake;
}

const changesTab = () => screen.queryByRole("tab", { name: "Changes" });

test("the worktree page opens on Changes, which reads the worktree through the review client", async () => {
  const review = vi.fn(async () => reviewJson());
  await openWorktreePage({ reviewApi: { review } as unknown as ReviewApi });
  expect(changesTab()?.getAttribute("aria-selected")).toBe("true");
  expect(review).toHaveBeenCalledWith(CODE_ID, WORKTREE_ID, expect.anything());
  expect(screen.getByText("src/login.ts")).toBeTruthy();
});

test("without a review client the worktree has no page", async () => {
  await openWorktreePage();
  expect(screen.queryByRole("region", { name: "fix-login" })).toBeNull();
  expect(changesTab()).toBeNull();
});

test("a link in Review sends open.url with that URL", async () => {
  const review = vi.fn(async () => reviewJson({ pull_request_url: "https://example.test/pull/1" }));
  const fake = await openWorktreePage({ reviewApi: { review } as unknown as ReviewApi });
  await click(screen.getByRole("button", { name: "Open pull request page" }));
  expect(fake.socket.sent.filter((message) => message.type === "open.url")).toEqual([
    { type: "open.url", url: "https://example.test/pull/1" },
  ]);
});

test("leaving a worktree's page with a commit message written asks, and staying keeps it", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  await openWorktreePage({
    reviewApi: { review: vi.fn(async () => reviewJson()) } as unknown as ReviewApi,
  });
  const box = () => screen.getByLabelText<HTMLTextAreaElement>("Commit message");
  const tree = within(screen.getByRole("navigation", { name: "Projects" }));
  const destination = (name: string) =>
    within(screen.getByRole("navigation", { name: "Destinations" })).getByRole("button", { name });
  fireEvent.change(box(), { target: { value: "Fix the login" } });

  // The page itself, chosen again, loses nothing.
  await click(tree.getByRole("button", { name: "fix-login" }));
  expect(confirm).not.toHaveBeenCalled();

  await click(screen.getByRole("button", { name: "← app" }));
  expect(confirm).toHaveBeenCalledTimes(1);
  await click(destination("Chat"));
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(box().value).toBe("Fix the login");

  confirm.mockReturnValue(true);
  await click(screen.getByRole("button", { name: "← app" }));
  expect(confirm).toHaveBeenCalledTimes(3);
  expect(screen.queryByLabelText("Commit message")).toBeNull();
  // The message went with the page, so nothing asks again.
  await click(tree.getByRole("button", { name: "fix-login" }));
  expect(confirm).toHaveBeenCalledTimes(3);
});
