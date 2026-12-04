/**
 * The checks client as App wires it: a worktree's page in Projects gets a Checks tab from the
 * `checksApi` it is given (and none without it), on every supported desktop, and the tab reads that
 * worktree's checks. The checks client and the Checks tab have their own suites.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, sessionRow } from "../../accept/m3b/fakes";
import type { ChecksApi } from "../../clients/code/checksApi";
import { checksRefusal } from "../../clients/code/checkWords";
import type { CodeApi } from "../../clients/code/codeApi";
import type { ReviewApi } from "../../clients/code/reviewApi";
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
  delete (window.navigator as { platform?: string }).platform;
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
const reviewApi = {
  review: pending,
  view: pending,
  commit: pending,
  integrate: pending,
  push: pending,
  check: pending,
} as ReviewApi;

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

/** App with the worktree's page open in Projects; `over` holds the client under test. */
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
      reviewApi={reviewApi}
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

const checksTab = () => screen.queryByRole("tab", { name: "Checks" });

test("the worktree page gets a Checks tab from the checks client, and none without it", async () => {
  await openWorktreePage({ checksApi: { list: vi.fn(pending) } as unknown as ChecksApi });
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toContain("Checks");
  cleanup();
  await openWorktreePage();
  expect(screen.getByRole("region", { name: "fix-login" })).toBeTruthy();
  expect(checksTab()).toBeNull();
});

test("the Checks tab reads that worktree's checks through the client", async () => {
  const list = vi.fn(pending);
  await openWorktreePage({ checksApi: { list } as unknown as ChecksApi });
  expect(list).not.toHaveBeenCalled();
  await click(checksTab() as HTMLElement);
  expect(list).toHaveBeenCalledWith(CODE_ID, WORKTREE_ID, expect.anything());
});

test.each(["Win32", "MacIntel", "Linux x86_64"])("checks are available on %s", async (platform) => {
  Object.defineProperty(window.navigator, "platform", { value: platform, configurable: true });
  const list = vi.fn(pending);
  await openWorktreePage({ checksApi: { list } as unknown as ChecksApi });
  await click(checksTab() as HTMLElement);
  expect(screen.queryByText(checksRefusal("unsupported_platform"))).toBeNull();
  expect(list).toHaveBeenCalled();
});
