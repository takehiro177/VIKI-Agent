/**
 * Review's Send to chat as App wires it: the Workbench (stubbed to the props it receives) gets the
 * pulls client with the chats rooted in a worktree, and Send to chat puts the review's text after
 * an existing worktree chat's draft, unsent, and opens that chat; a busy or too-full draft refuses
 * and changes nothing, and with no chat a new one starts rooted in the worktree. The pulls client
 * and the pull request block have their own suites.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, sessionRow } from "../../accept/m3b/fakes";
import type { CodeApi } from "../../clients/code/codeApi";
import type { PullsApi } from "../../clients/code/pullsApi";
import type { ReviewApi } from "../../clients/code/reviewApi";
import {
  type RootsApi,
  RootsApiError,
  type SessionRootJson,
  type WorktreeJson,
} from "../../clients/code/rootsApi";
import type { WorkbenchProps } from "../../components/Workbench";
import type { WorkbenchReview } from "../../components/Workbench/Workbench";
import { resetRoots } from "../../state/sessionRoots";
import { FAKE_GENERATION, type FakeDurable, fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";
import { openWorkbench } from "../../testWorkbench";

const CODE_ID = "55555555-5555-4555-8555-555555555555";
const WORKTREE_ID = "77777777-7777-4777-8777-777777777777";
const TREE_SESSION = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FOLDER_SESSION = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const AT = "2026-11-20T08:00:00Z";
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

const shown: { review: WorkbenchReview | undefined } = { review: undefined };

vi.mock("../../components/Workbench", () => ({
  Workbench: (props: WorkbenchProps) => {
    shown.review = props.review;
    return (
      <section>
        <h1>Workbench stub</h1>
        <p data-testid="pulls">{props.review?.pulls ? "pulls prop" : "no pulls prop"}</p>
      </section>
    );
  },
}));

beforeEach(() => {
  window.sessionStorage.clear();
  shown.review = undefined;
  resetRoots();
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  resetRoots();
});

function codeApi(): CodeApi {
  const pending = () => new Promise<never>(() => {});
  return {
    tree: pending,
    file: pending,
    search: pending,
    changes: pending,
    diff: pending,
    save: pending,
  };
}

const worktree: WorktreeJson = {
  worktree_id: WORKTREE_ID,
  workspace_id: CODE_ID,
  branch: "viki/thing",
  base_oid: "a".repeat(40),
  path: "area/thing",
  state: "ready",
  created_at: AT,
  updated_at: AT,
};

function rootsApi(seed: SessionRootJson[]): RootsApi {
  const unavailable = vi.fn(async () => {
    throw new RootsApiError("unavailable");
  });
  return {
    roots: async () => ({ roots: [...seed], truncated: false }),
    worktrees: async () => ({ worktrees: [worktree], truncated: false }),
    record: vi.fn(async (root: SessionRootJson) => root) as RootsApi["record"],
    create: vi.fn(),
    remove: vi.fn(),
    archives: unavailable,
    cleanup: unavailable,
    restore: unavailable,
  };
}

function shellApi() {
  const code = workspaceFixture({ workspace_id: CODE_ID, kind: "code", name: "app code" });
  return fakeShellApi({
    capabilities: capabilitiesFixture({
      workspace: {
        shared_scratch: false,
        chat_only: false,
        active: {
          id: CODE_ID,
          kind: "code",
          name: "app code",
          policy: code.policy,
          layout: "unknown",
          source: "created",
          aliased: false,
          root_available: true,
        },
      },
    }),
    settings: settingsFixture({ "onboarding.completed": true }),
    workspaces: { ...listingFixture([code]), active_id: CODE_ID, chat_only: false },
  });
}

const pullsApi = { status: vi.fn(), comments: vi.fn() } as unknown as PullsApi;
const reviewApi = { review: vi.fn() } as unknown as ReviewApi;

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

async function mountCode(
  options: { pulls?: boolean; seed?: SessionRootJson[]; durable?: FakeDurable } = {},
) {
  const fake = fakeViki();
  const durable = options.durable ?? fakeDurable();
  const roots = rootsApi(
    options.seed ?? [
      { session_id: TREE_SESSION, workspace_id: CODE_ID, worktree_id: WORKTREE_ID },
      { session_id: FOLDER_SESSION, workspace_id: CODE_ID, worktree_id: null },
    ],
  );
  render(
    <App
      viki={fake.viki}
      rest={fakeRest({
        sessions: [
          sessionRow({ session_id: TREE_SESSION, title: "Fix the thing" }),
          sessionRow({ session_id: FOLDER_SESSION, title: "Folder chat" }),
        ],
      })}
      durable={durable}
      shell={shellApi()}
      codeApi={codeApi()}
      reviewApi={reviewApi}
      rootsApi={roots}
      {...(options.pulls === false ? {} : { pullsApi })}
    />,
  );
  act(() => fake.socket.open());
  await settled();
  await openWorkbench();
  await settled();
  return { fake, durable, roots };
}

async function sendToChat(
  target: { session_id: string } | { workspace_id: string; worktree_id: string },
  text = TEXT,
) {
  let answer: string | null | undefined;
  await act(async () => {
    answer = await shown.review?.pulls?.onSendToChat(target, text);
  });
  await settled();
  return answer;
}

/** A durable store whose tree chat already holds an unsent draft. */
function withDraft(text: string): FakeDurable {
  const durable = fakeDurable();
  durable.drafts.set(TREE_SESSION, { key: TREE_SESSION, revision: 1, text, saved_at: AT });
  return durable;
}

const inCodeView = () => screen.queryByText("Workbench stub") !== null;
const nothingSent = (fake: ReturnType<typeof fakeViki>, durable: FakeDurable) => {
  expect(durable.submissions).toEqual([]);
  expect(
    fake.socket.sent.filter((message) => message.type !== "open.url" && "text" in message),
  ).toEqual([]);
};

test("the Workbench's Review gets the pulls client, and none without it", async () => {
  await mountCode();
  expect(screen.getByTestId("pulls").textContent).toBe("pulls prop");
  expect(shown.review?.pulls?.api).toBe(pullsApi);
  cleanup();
  await mountCode({ pulls: false });
  expect(screen.getByTestId("pulls").textContent).toBe("no pulls prop");
});

test("the chats in a worktree are the ones rooted there, with their titles", async () => {
  await mountCode();
  expect(shown.review?.pulls?.chatsIn(WORKTREE_ID)).toEqual([
    { session_id: TREE_SESSION, title: "Fix the thing" },
  ]);
  expect(shown.review?.pulls?.chatsIn("88888888-8888-4888-8888-888888888888")).toEqual([]);
});

test("Send to chat puts the text after an existing worktree chat's draft and opens it, unsent", async () => {
  const { fake, durable } = await mountCode({ durable: withDraft("My notes") });
  const newSession = vi.spyOn(fake.viki.actions, "newSession");
  const opened = vi.spyOn(fake.viki.actions, "openExistingSession");
  expect(await sendToChat({ session_id: TREE_SESSION })).toBeNull();
  expect(inCodeView()).toBe(false);
  expect(newSession).not.toHaveBeenCalled();
  expect(opened).toHaveBeenCalledWith(TREE_SESSION);
  expect(document.querySelector(".conversation-title")?.textContent).toBe("Fix the thing");
  const box = screen.getByLabelText("Message") as HTMLTextAreaElement;
  expect(box.value).toBe(`My notes\n\n${TEXT}`);
  nothingSent(fake, durable);
});

test("an empty draft takes the text alone", async () => {
  const { fake, durable } = await mountCode();
  expect(await sendToChat({ session_id: TREE_SESSION })).toBeNull();
  expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe(TEXT);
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
  const { fake, durable } = await mountCode({ durable: withDraft("My notes") });
  expect(await sendToChat({ session_id: TREE_SESSION })).toBe("draft_busy");
  expect(inCodeView()).toBe(true);
  expect(durable.saves).toEqual([]);
  expect(durable.drafts.get(TREE_SESSION)?.text).toBe("My notes");
  nothingSent(fake, durable);
});

test("a draft the text would push over the cap refuses as too long and changes nothing", async () => {
  const full = "x".repeat((1 << 20) - 10);
  const { fake, durable } = await mountCode({ durable: withDraft(full) });
  expect(await sendToChat({ session_id: TREE_SESSION })).toBe("too_long");
  expect(inCodeView()).toBe(true);
  expect(durable.saves).toEqual([]);
  nothingSent(fake, durable);
});

test("with no chat in the worktree, a new chat starts rooted there with the text", async () => {
  const { fake, durable, roots } = await mountCode({ seed: [] });
  const newSession = vi.spyOn(fake.viki.actions, "newSession");
  expect(await sendToChat({ workspace_id: CODE_ID, worktree_id: WORKTREE_ID })).toBeNull();
  const record = vi.mocked(roots.record);
  expect(record).toHaveBeenCalledTimes(1);
  expect(record.mock.calls[0]?.[0]).toMatchObject({
    workspace_id: CODE_ID,
    worktree_id: WORKTREE_ID,
  });
  expect(newSession).toHaveBeenCalledWith(record.mock.calls[0]?.[0].session_id);
  expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe(TEXT);
  nothingSent(fake, durable);
});
