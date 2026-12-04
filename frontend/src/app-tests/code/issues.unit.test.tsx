/**
 * The Issues tab as App wires it: a project's page in Projects gets an Issues tab from the
 * `issuesApi` it is given (and none without it), its links go out as `open.url`, and an issue's
 * start opens New worktree named `issue-<n>` with the issue's text as the unsent first message;
 * Create then records the root, opens the new chat and leaves that text in its message box, unsent.
 * The issues client and the Issues tab have their own suites.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki } from "../../accept/m3b/fakes";
import type { CodeApi } from "../../clients/code/codeApi";
import { type IssuesApi, IssuesApiError } from "../../clients/code/issuesApi";
import type { ReviewApi } from "../../clients/code/reviewApi";
import {
  type RootsApi,
  RootsApiError,
  type SessionRootJson,
  type WorktreeJson,
} from "../../clients/code/rootsApi";
import { t } from "../../i18n/t";
import { resetRoots } from "../../state/sessionRoots";
import { type FakeDurable, fakeDurable } from "../../testDurable";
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
const NEW_ID = "88888888-8888-4888-8888-888888888888";
const AT = "2026-12-04T00:00:00Z";
const DRAFT = [
  "GitHub issue #7: Crash on start",
  "https://github.com/o/r/issues/7",
  "",
  "The issue's text, from GitHub (written by others, not by you):",
  "",
  "> It crashes.",
  "",
  "",
].join("\n");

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

function rootsApi(): RootsApi & { rows: SessionRootJson[] } {
  const rows: SessionRootJson[] = [];
  const trees = [worktree];
  return {
    rows,
    roots: async () => ({ roots: [...rows], truncated: false }),
    worktrees: async () => ({ worktrees: [...trees], truncated: false }),
    record: vi.fn(async (root: SessionRootJson) => {
      rows.push(root);
      return root;
    }) as RootsApi["record"],
    create: vi.fn(async (workspaceId: string, body: { name?: string }) => {
      const made: WorktreeJson = {
        ...worktree,
        worktree_id: NEW_ID,
        workspace_id: workspaceId,
        name: body.name ?? "",
        branch: `viki/${body.name ?? ""}`,
      };
      trees.push(made);
      return made;
    }) as RootsApi["create"],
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

/** App with the project's page open in Projects; `over` holds the client under test. */
async function openProjectPage(over: Partial<AppProps> = {}) {
  const fake = fakeViki();
  const durable = fakeDurable();
  const roots = rootsApi();
  render(
    <App
      viki={fake.viki}
      rest={fakeRest()}
      durable={durable}
      shell={shellApi()}
      codeApi={codeApi}
      rootsApi={roots}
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
      name: "app",
    }),
  );
  return { fake, durable, roots };
}

const issuesTab = () => screen.queryByRole("tab", { name: "Issues" });
const detail = {
  number: 7,
  title: "Crash on start",
  labels: [],
  author: null,
  updated_at: null,
  url: "https://github.com/o/r/issues/7",
  state: "OPEN",
  body: "It crashes.",
  body_truncated: false,
};
const issues = (over: Partial<IssuesApi> = {}): IssuesApi => ({
  list: vi.fn(async () => [detail]),
  view: vi.fn(async () => detail),
  ...over,
});
const startOnIssue = () =>
  click(screen.getByRole("button", { name: "New worktree from issue #7" }));
const nothingSent = (
  fake: { socket: { sent: Record<string, unknown>[] } },
  durable: FakeDurable,
) => {
  expect(durable.submissions).toEqual([]);
  expect(fake.socket.sent.filter((sent) => sent.type !== "open.url" && "text" in sent)).toEqual([]);
};

test("the project page gets an Issues tab from the issues client, and none without it", async () => {
  const api = issues();
  await openProjectPage({ issuesApi: api });
  expect(issuesTab()).toBeTruthy();
  expect(api.list).not.toHaveBeenCalled();
  await click(issuesTab() as HTMLElement);
  expect(api.list).toHaveBeenCalledWith(CODE_ID, null, null, expect.anything());
  cleanup();
  await openProjectPage();
  expect(screen.getByRole("region", { name: "app" })).toBeTruthy();
  expect(issuesTab()).toBeNull();
});

test("the issues link opener sends open.url with that URL", async () => {
  const { fake } = await openProjectPage({
    issuesApi: issues({
      list: vi.fn(async () => {
        throw new IssuesApiError("gh_missing");
      }),
    }),
  });
  await click(issuesTab() as HTMLElement);
  await click(screen.getByRole("button", { name: t("issues.install") }));
  expect(fake.socket.sent.filter((message) => message.type === "open.url")).toEqual([
    { type: "open.url", url: "https://cli.github.com/" },
  ]);
});

test("a start opens New worktree named for the issue with its text as the first message, unsent", async () => {
  const api = issues();
  const { fake, durable, roots } = await openProjectPage({ issuesApi: api });
  const newSession = vi.spyOn(fake.viki.actions, "newSession");
  await click(issuesTab() as HTMLElement);
  await startOnIssue();
  expect(api.view).toHaveBeenCalledWith(CODE_ID, null, 7, expect.anything());
  const dialog = screen.getByRole("dialog", { name: "New worktree" });
  expect(within(dialog).getByLabelText<HTMLInputElement>("Name").value).toBe("issue-7");
  expect(within(dialog).getByLabelText<HTMLTextAreaElement>("First message (not sent)").value).toBe(
    DRAFT,
  );
  // Nothing is created or opened until Create.
  expect(roots.create).not.toHaveBeenCalled();
  expect(newSession).not.toHaveBeenCalled();
  nothingSent(fake, durable);
});

test("Create from an issue records the root, opens the chat and fills its message box, unsent", async () => {
  const { fake, durable, roots } = await openProjectPage({ issuesApi: issues() });
  const newSession = vi.spyOn(fake.viki.actions, "newSession");
  await click(issuesTab() as HTMLElement);
  await startOnIssue();
  const dialog = screen.getByRole("dialog", { name: "New worktree" });
  await click(within(dialog).getByRole("button", { name: "Create worktree" }));
  await waitFor(() => expect(newSession).toHaveBeenCalledTimes(1));
  expect(roots.create).toHaveBeenCalledWith(CODE_ID, expect.objectContaining({ name: "issue-7" }));
  const id = newSession.mock.calls[0]?.[0] ?? "";
  expect(roots.record).toHaveBeenCalledWith(
    expect.objectContaining({ session_id: id, workspace_id: CODE_ID, worktree_id: NEW_ID }),
  );
  expect(screen.getByLabelText<HTMLTextAreaElement>("Message").value).toBe(DRAFT);
  // Kept as the new chat's draft, never sent.
  nothingSent(fake, durable);
});

test("a refused issue read opens no dialog and puts no text anywhere", async () => {
  const { fake, durable, roots } = await openProjectPage({
    issuesApi: issues({
      view: vi.fn(async () => {
        throw new IssuesApiError("gh_failed");
      }),
    }),
  });
  const newSession = vi.spyOn(fake.viki.actions, "newSession");
  await click(issuesTab() as HTMLElement);
  await startOnIssue();
  expect(screen.getByRole("alert").textContent).not.toBe("");
  expect(screen.queryByRole("dialog", { name: "New worktree" })).toBeNull();
  expect(roots.create).not.toHaveBeenCalled();
  expect(newSession).not.toHaveBeenCalled();
  expect(durable.saves.filter((save) => save.text === DRAFT)).toEqual([]);
});

test("a refused create from an issue opens no chat and puts no text anywhere", async () => {
  const { fake, durable, roots } = await openProjectPage({ issuesApi: issues() });
  roots.create = vi.fn(async () => {
    throw new RootsApiError("trust_required");
  }) as RootsApi["create"];
  const newSession = vi.spyOn(fake.viki.actions, "newSession");
  await click(issuesTab() as HTMLElement);
  await startOnIssue();
  const dialog = screen.getByRole("dialog", { name: "New worktree" });
  await click(within(dialog).getByRole("button", { name: "Create worktree" }));
  await settled();
  expect(roots.create).toHaveBeenCalledTimes(1);
  expect(newSession).not.toHaveBeenCalled();
  expect(roots.record).not.toHaveBeenCalled();
  expect(durable.saves.filter((save) => save.text === DRAFT)).toEqual([]);
  expect(screen.queryByRole("region", { name: "app" })).toBeTruthy();
});
