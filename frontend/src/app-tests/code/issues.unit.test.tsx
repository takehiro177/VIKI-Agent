/**
 * The Issues tab as App wires it: the Workbench (stubbed to the props it receives) gets the issues
 * client and a link opener that sends `open.url`, and Open a chat's start records the root, opens
 * the new chat and leaves the issue's text in its message box, unsent. The issues client and the
 * Issues tab have their own suites.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki } from "../../accept/m3b/fakes";
import type { CodeApi } from "../../clients/code/codeApi";
import type { IssuesApi } from "../../clients/code/issuesApi";
import { type RootsApi, RootsApiError, type SessionRootJson } from "../../clients/code/rootsApi";
import type { WorkbenchProps } from "../../components/Workbench";
import type { WorkbenchIssues, WorkbenchRoots } from "../../components/Workbench/Workbench";
import { resetRoots } from "../../state/sessionRoots";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";
import { openWorkbench } from "../../testWorkbench";

const CODE_ID = "55555555-5555-4555-8555-555555555555";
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

const shown: { roots: WorkbenchRoots | undefined; issues: WorkbenchIssues | undefined } = {
  roots: undefined,
  issues: undefined,
};

vi.mock("../../components/Workbench", () => ({
  Workbench: (props: WorkbenchProps) => {
    shown.roots = props.roots;
    shown.issues = props.issues;
    return (
      <section>
        <h1>Workbench stub</h1>
        <p data-testid="issues">{props.issues ? "issues prop" : "no issues prop"}</p>
      </section>
    );
  },
}));

beforeEach(() => {
  window.sessionStorage.clear();
  shown.roots = undefined;
  shown.issues = undefined;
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

function rootsApi(): RootsApi {
  const unavailable = vi.fn(async () => {
    throw new RootsApiError("unavailable");
  });
  return {
    roots: async () => ({ roots: [], truncated: false }),
    worktrees: async () => ({ worktrees: [], truncated: false }),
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

const issuesApi = { list: vi.fn(), view: vi.fn() } as unknown as IssuesApi;

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

async function mountCode(issues: IssuesApi | undefined, roots?: RootsApi) {
  const fake = fakeViki();
  const durable = fakeDurable();
  render(
    <App
      viki={fake.viki}
      rest={fakeRest()}
      durable={durable}
      shell={shellApi()}
      codeApi={codeApi()}
      {...(issues ? { issuesApi: issues } : {})}
      {...(roots ? { rootsApi: roots } : {})}
    />,
  );
  act(() => fake.socket.open());
  await settled();
  await openWorkbench();
  return { fake, durable };
}

test("the Workbench gets the issues client, and none without it", async () => {
  await mountCode(issuesApi);
  expect(screen.getByTestId("issues").textContent).toBe("issues prop");
  expect(shown.issues?.api).toBe(issuesApi);
  cleanup();
  await mountCode(undefined);
  expect(screen.getByTestId("issues").textContent).toBe("no issues prop");
});

test("the issues link opener sends open.url with that URL", async () => {
  const { fake } = await mountCode(issuesApi);
  act(() => shown.issues?.onOpenUrl("https://cli.github.com/"));
  expect(fake.socket.sent.filter((message) => message.type === "open.url")).toEqual([
    { type: "open.url", url: "https://cli.github.com/" },
  ]);
});

test("a start with a draft records the root, opens the chat and fills its message box, unsent", async () => {
  const roots = rootsApi();
  const { fake, durable } = await mountCode(issuesApi, roots);
  const newSession = vi.spyOn(fake.viki.actions, "newSession");
  let answer: string | null | undefined;
  await act(async () => {
    answer = await shown.roots?.onStartSession({ workspace_id: CODE_ID, worktree_id: null }, DRAFT);
  });
  await settled();
  expect(answer).toBeNull();
  const record = vi.mocked(roots.record);
  expect(record).toHaveBeenCalledTimes(1);
  const id = record.mock.calls[0]?.[0].session_id ?? "";
  expect(record.mock.calls[0]?.[0]).toMatchObject({ workspace_id: CODE_ID, worktree_id: null });
  expect(newSession).toHaveBeenCalledWith(id);
  const box = screen.getByLabelText("Message") as HTMLTextAreaElement;
  expect(box.value).toBe(DRAFT);
  // Kept as the new chat's draft, never sent.
  expect(durable.submissions).toEqual([]);
  expect(
    fake.socket.sent.filter((message) => message.type !== "open.url" && "text" in message),
  ).toEqual([]);
});

test("a refused start puts no text anywhere", async () => {
  const roots = rootsApi();
  roots.record = vi.fn(async () => {
    throw new RootsApiError("trust_required");
  });
  const { fake, durable } = await mountCode(issuesApi, roots);
  const newSession = vi.spyOn(fake.viki.actions, "newSession");
  let answer: string | null | undefined;
  await act(async () => {
    answer = await shown.roots?.onStartSession({ workspace_id: CODE_ID, worktree_id: null }, DRAFT);
  });
  expect(answer).toBe("trust_required");
  expect(newSession).not.toHaveBeenCalled();
  expect(durable.saves.filter((save) => save.text === DRAFT)).toEqual([]);
  expect(screen.getByText("Workbench stub")).toBeTruthy();
});
