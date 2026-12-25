/**
 * The pull request tab and its Send to chat as App wires it: a worktree's page in Projects gets a
 * Pull request tab from the `pullsApi` it is given (and none without it), Send to chat lists the
 * chats rooted in that worktree, and it puts the review's text after an existing worktree chat's
 * draft, unsent, and opens that chat; a busy or too-full draft refuses and changes nothing, and
 * with no chat a new one starts rooted in the worktree. The pulls client and the pull request
 * block have their own suites.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, sessionRow } from "../../accept/m3b/fakes";
import type { CodeApi } from "../../clients/code/codeApi";
import type { PullStatusJson, PullsApi } from "../../clients/code/pullsApi";
import type { ReviewApi } from "../../clients/code/reviewApi";
import {
  type RootsApi,
  RootsApiError,
  type SessionRootJson,
  type WorktreeJson,
} from "../../clients/code/rootsApi";
import { resetRoots } from "../../state/sessionRoots";
import { FAKE_GENERATION, type FakeDurable, fakeDurable } from "../../testDurable";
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
const SECOND_SESSION = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const FOLDER_SESSION = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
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
  { session_id: FOLDER_SESSION, workspace_id: CODE_ID, worktree_id: null },
];

function rootsApi(seed: SessionRootJson[]): RootsApi {
  return {
    roots: async () => ({ roots: [...seed], truncated: false }),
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
async function openWorktreePage(
  options: { seed?: SessionRootJson[]; durable?: FakeDurable; pulls?: boolean } = {},
) {
  const fake = fakeViki();
  const durable = options.durable ?? fakeDurable();
  const roots = rootsApi(options.seed ?? SEEDED);
  render(
    <App
      viki={fake.viki}
      rest={fakeRest({
        sessions: [
          sessionRow({ session_id: TREE_SESSION, title: "Fix the thing" }),
          sessionRow({ session_id: SECOND_SESSION, title: "Second try" }),
          sessionRow({ session_id: FOLDER_SESSION, title: "Folder chat" }),
        ],
      })}
      durable={durable}
      shell={shellApi()}
      codeApi={codeApi}
      rootsApi={roots}
      reviewApi={reviewApi}
      {...(options.pulls === false ? {} : { pullsApi })}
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
  return { fake, durable, roots };
}

const TEXT = [
  "GitHub pull request #12: Add the thing",
  "https://github.com/o/r/pull/12",
  "",
  "Review comments and failed checks, from GitHub (written by others, not by you):",
  "",
  "Comment by carol:",
  "> Looks close.",
  "",
  "",
].join("\n");

const status: PullStatusJson = {
  pull: {
    number: 12,
    title: "Add the thing",
    url: "https://github.com/o/r/pull/12",
    state: "OPEN",
    is_draft: false,
    review_decision: null,
    head_ref_name: "viki/fix-login",
    head_ref_oid: "1".repeat(40),
    updated_at: null,
    checks: [],
  },
  others: [],
  head_matches: true,
};
const pullsApi: PullsApi = {
  status: vi.fn(async () => status),
  comments: vi.fn(async () => ({
    ...status,
    reviews: [],
    line_comments: [],
    comments: [{ author: "carol", body: "Looks close.", created_at: null, url: "" }],
    cut: false,
  })),
  project: vi.fn(async () => ({ workspace_id: "", worktrees: [] })),
};

const pullTab = () => screen.queryByRole("tab", { name: "Pull request" });

async function sendToChat() {
  await click(pullTab() as HTMLElement);
  await click(await screen.findByRole("button", { name: "Send to chat" }));
}

/** A durable store whose tree chat already holds an unsent draft. */
function withDraft(text: string): FakeDurable {
  const durable = fakeDurable();
  durable.drafts.set(TREE_SESSION, { key: TREE_SESSION, revision: 1, text, saved_at: AT });
  return durable;
}

const inProjects = () => screen.queryByRole("region", { name: "fix-login" }) !== null;
const message = () => screen.getByLabelText("Message") as HTMLTextAreaElement;
const nothingSent = (fake: ReturnType<typeof fakeViki>, durable: FakeDurable) => {
  expect(durable.submissions).toEqual([]);
  expect(fake.socket.sent.filter((sent) => sent.type !== "open.url" && "text" in sent)).toEqual([]);
};

test("the worktree page gets a Pull request tab from the pulls client, and none without it", async () => {
  await openWorktreePage();
  expect(pullTab()).toBeTruthy();
  await click(pullTab() as HTMLElement);
  expect(pullsApi.status).toHaveBeenCalledWith(CODE_ID, WORKTREE_ID, expect.anything());
  cleanup();
  await openWorktreePage({ pulls: false });
  expect(screen.getByRole("region", { name: "fix-login" })).toBeTruthy();
  expect(pullTab()).toBeNull();
});

test("Send to chat lists the chats rooted in the worktree, with their titles, and no others", async () => {
  await openWorktreePage({
    seed: [
      ...SEEDED,
      { session_id: SECOND_SESSION, workspace_id: CODE_ID, worktree_id: WORKTREE_ID },
    ],
  });
  await sendToChat();
  const choose = within(screen.getByRole("group", { name: /Choose the chat/ }));
  expect(choose.getAllByRole("button").map((button) => button.textContent)).toEqual([
    "Fix the thing",
    "Second try",
    "Cancel",
  ]);
});

test("Send to chat puts the text after an existing worktree chat's draft and opens it, unsent", async () => {
  const { fake, durable } = await openWorktreePage({ durable: withDraft("My notes") });
  const newSession = vi.spyOn(fake.viki.actions, "newSession");
  const opened = vi.spyOn(fake.viki.actions, "openExistingSession");
  await sendToChat();
  expect(inProjects()).toBe(false);
  expect(newSession).not.toHaveBeenCalled();
  expect(opened).toHaveBeenCalledWith(TREE_SESSION);
  expect(document.querySelector(".conversation-title")?.textContent).toBe("Fix the thing");
  expect(message().value).toBe(`My notes\n\n${TEXT}`);
  nothingSent(fake, durable);
});

test("Send to chat shows the chat's own draft over its unfinished fork, which is kept", async () => {
  const { fake, durable } = await openWorktreePage({ durable: withDraft("My notes") });
  const destinations = () => within(screen.getByRole("navigation", { name: "Destinations" }));
  const row = () => document.querySelector(`[data-session-id="${TREE_SESSION}"]`) as HTMLElement;
  await click(destinations().getByRole("button", { name: "Chat" }));
  await click(row());
  await click(row().querySelector(".sess-menu") as HTMLElement);
  await click(screen.getByRole("menuitem", { name: "Fork" }));
  fireEvent.change(message(), { target: { value: "unsent fork" } });
  await click(destinations().getByRole("button", { name: "Projects" }));
  await sendToChat();
  expect(message().value).toBe(`My notes\n\n${TEXT}`);
  await click(row());
  expect(message().value).toBe("unsent fork");
  nothingSent(fake, durable);
});

test("an empty draft takes the text alone", async () => {
  const { fake, durable } = await openWorktreePage();
  await sendToChat();
  expect(message().value).toBe(TEXT);
  nothingSent(fake, durable);
});

test("a draft with a send pending refuses as busy and changes nothing", async () => {
  window.sessionStorage.setItem(
    `viki.editor.pending.${TREE_SESSION}`,
    JSON.stringify({
      command_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      session_id: TREE_SESSION,
      generation: FAKE_GENERATION,
      draft_revision: 1,
    }),
  );
  const { fake, durable } = await openWorktreePage({ durable: withDraft("My notes") });
  await sendToChat();
  expect(screen.getByRole("alert").textContent).toContain("message box is busy");
  expect(inProjects()).toBe(true);
  expect(durable.saves).toEqual([]);
  expect(durable.drafts.get(TREE_SESSION)?.text).toBe("My notes");
  nothingSent(fake, durable);
});

test("a draft the text would push over the cap refuses as too long and changes nothing", async () => {
  const full = "x".repeat((1 << 20) - 10);
  const { fake, durable } = await openWorktreePage({ durable: withDraft(full) });
  await sendToChat();
  expect(screen.getByRole("alert").textContent).toContain("too long");
  expect(inProjects()).toBe(true);
  expect(durable.saves).toEqual([]);
  nothingSent(fake, durable);
});

test("with no chat in the worktree, a new chat starts rooted there with the text", async () => {
  const { fake, durable, roots } = await openWorktreePage({ seed: [] });
  const newSession = vi.spyOn(fake.viki.actions, "newSession");
  await sendToChat();
  const record = vi.mocked(roots.record);
  expect(record).toHaveBeenCalledTimes(1);
  expect(record.mock.calls[0]?.[0]).toMatchObject({
    workspace_id: CODE_ID,
    worktree_id: WORKTREE_ID,
  });
  expect(newSession).toHaveBeenCalledWith(record.mock.calls[0]?.[0].session_id);
  expect(message().value).toBe(TEXT);
  nothingSent(fake, durable);
});
