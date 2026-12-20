import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, sessionRow } from "../../accept/m3b/fakes";
import type { CodeApi } from "../../clients/code/codeApi";
import type { ReviewApi } from "../../clients/code/reviewApi";
import type { WorktreeJson } from "../../clients/code/rootsApi";
import type {
  SessionMetadata,
  SessionMetadataApi,
} from "../../clients/conversations/sessionMetadataApi";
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
import { emptyRootsApi, fakePullsApi, openProjects, pullJson } from "../projects/testProjects";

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
  vi.useRealTimers();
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
const reviewApi: ReviewApi = {
  review: pending,
  view: pending,
  commit: pending,
  integrate: pending,
  push: pending,
  check: pending,
};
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

test.each([
  "starts before sending",
  "starts while loading the draft",
  "finishes while loading the draft",
])("Send to chat refuses when archiving %s", async (when) => {
  const row: SessionMetadata = {
    session_id: TREE_SESSION,
    revision: 1,
    title: "",
    pinned: false,
    archived: false,
  };
  const organization: SessionMetadataApi = {
    list: async () => [row],
    patch: vi.fn(async () =>
      when === "finishes while loading the draft"
        ? { ...row, revision: 2, archived: true }
        : pending(),
    ),
    remove: async () => true,
  };
  const roots = emptyRootsApi();
  roots.roots = async () => ({
    roots: [{ session_id: TREE_SESSION, workspace_id: CODE_ID, worktree_id: WORKTREE_ID }],
    truncated: false,
  });
  roots.worktrees = async () => ({ worktrees: [worktree], truncated: false });
  const pulls = fakePullsApi(WORKTREE_ID, pullJson("1".repeat(40)));
  const pullsApi = {
    ...pulls.api,
    comments: async () => ({
      ...(await pulls.api.comments()),
      comments: [{ author: "carol", body: "Looks close.", created_at: null, url: "" }],
    }),
  };
  const durable = fakeDurable();
  durable.drafts.set(TREE_SESSION, {
    key: TREE_SESSION,
    revision: 1,
    text: "My notes",
    saved_at: AT,
  });
  const fake = fakeViki();
  const { container } = render(
    <App
      viki={fake.viki}
      rest={fakeRest({
        sessions: [sessionRow({ session_id: TREE_SESSION, title: "Fix the thing" })],
      })}
      durable={durable}
      shell={shellApi()}
      codeApi={codeApi}
      rootsApi={roots}
      reviewApi={reviewApi}
      pullsApi={pullsApi}
      organization={organization}
    />,
  );
  act(() => fake.socket.open());
  await settled();
  await openProjects();
  await click(
    within(screen.getByRole("navigation", { name: "Projects" })).getByRole("button", {
      name: "fix-login",
    }),
  );
  await click(screen.getByRole("tab", { name: "Pull request" }));
  const send = screen.getByRole("button", { name: "Send to chat" });
  const archive = container.querySelector(".sess-archive");
  if (!archive) throw new Error("no archive control");
  const load = Promise.withResolvers<void>();
  const readDraft = durable.getDraft;
  const read = vi.spyOn(durable, "getDraft").mockImplementation(async (key) => {
    if (key === TREE_SESSION) await load.promise;
    return readDraft(key);
  });
  vi.useFakeTimers();
  if (when === "starts before sending") {
    await click(archive);
    await click(send);
    expect(read).not.toHaveBeenCalledWith(TREE_SESSION);
  } else {
    await click(send);
    expect(read).toHaveBeenCalledWith(TREE_SESSION);
    await click(archive);
  }
  expect(organization.patch).toHaveBeenCalledTimes(1);
  await act(async () => load.resolve());
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getByRole("alert").textContent).toBe("That did not work. Try again.");
  expect(screen.getByRole("region", { name: "fix-login" })).toBeTruthy();
  expect(durable.drafts.get(TREE_SESSION)?.text).toBe("My notes");
  expect(durable.saves).toEqual([]);
});
