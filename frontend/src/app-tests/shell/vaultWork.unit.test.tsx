/**
 * The Overview tab of a vault chat as App wires it: "Uncommitted changes" with a dot on the
 * notes this chat changed, the branch and last commit line, a note row opening the note in Vault, a
 * folder row opening the folder, Shared projects, and the one extra rails read a landed reply makes
 * only while this tab is shown (never on first render). The sections have their own suites in
 * components/RightRail; this file pins what App hands them.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { emptyRails, fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import { type RootsApi, RootsApiError, type WorktreeJson } from "../../clients/code/rootsApi";
import type { Envelope, EventMap, Rails } from "../../protocol";
import { resetRoots } from "../../state/sessionRoots";
import type { VaultApi } from "../../state/vaultApi";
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
const VAULT_SESSION = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const AT = "2026-12-04T00:00:00Z";
const NOTE = "30-knowledge/Deny rules hold.md";
const USAGE = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 };

beforeEach(() => {
  window.sessionStorage.clear();
  resetRoots();
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  resetRoots();
});

const pending = () => new Promise<never>(() => {});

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

function rootsApi(): RootsApi {
  return {
    roots: async () => ({ roots: [], truncated: false }),
    worktrees: async () => ({ worktrees: [worktree], truncated: false }),
    record: vi.fn(async (root) => root) as RootsApi["record"],
    create: vi.fn() as RootsApi["create"],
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

function shellApi(sharedSetting: string[] = [CODE_ID]) {
  const vault = workspaceFixture();
  const code: WorkspaceJson = workspaceFixture({
    workspace_id: CODE_ID,
    kind: "code",
    name: "app",
    root: "C:/code/app",
    root_physical_id: "12:34",
  });
  const fixture = settingsFixture({ "onboarding.completed": true });
  return fakeShellApi({
    settings: {
      ...fixture,
      effective: { ...fixture.effective, "chat.workspace_ids": JSON.stringify(sharedSetting) },
    },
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
        shared_scratch: false,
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

function vaultApi(): VaultApi {
  return {
    entries: vi.fn().mockResolvedValue({
      entries: [],
      partial: false,
      partial_reasons: [],
      omitted: 0,
    }),
    metadata: vi.fn().mockResolvedValue({
      items: [],
      partial: false,
      partial_reasons: [],
      read_bytes: 0,
      omitted: 0,
    }),
    note: vi.fn(pending),
    backlinks: vi.fn(pending),
    history: vi.fn(pending),
    bookmarks: vi.fn().mockResolvedValue({ bookmarks: [] }),
    recovery: async () => [],
  } as unknown as VaultApi;
}

/** Five changes counted by git, three of them listed: a changed note, a new folder and a deleted
 * note. The last commit was two hours ago. */
function railsJson(over: Partial<Rails> = {}): Rails {
  return {
    ...emptyRails(),
    counts: { knowledge: 41, sources: 7, inbox: 3 },
    git: {
      state: "known",
      ref_state: "branch",
      branch: "main",
      head: "abc1234",
      committed_at: new Date(Date.now() - 2 * 3_600_000).toISOString(),
      dirty: 5,
    },
    changes: {
      paths: [
        { path: NOTE, change: "modified" },
        { path: "00-inbox/", change: "untracked" },
        { path: "30-knowledge/Old claim.md", change: "deleted" },
      ],
      truncated: false,
    },
    ...over,
  };
}

function mount(rails: Rails = railsJson(), shared: string[] = [CODE_ID]) {
  const { viki, socket } = fakeViki();
  const rest = fakeRest({
    sessions: [sessionRow({ session_id: VAULT_SESSION, title: "Vault chat" })],
    rails,
  });
  render(
    <App
      viki={viki}
      rest={rest}
      durable={fakeDurable()}
      shell={shellApi(shared)}
      codeApi={{
        tree: pending,
        file: pending,
        search: pending,
        changes: pending,
        diff: pending,
        save: pending,
      }}
      rootsApi={rootsApi()}
      vaultApi={vaultApi()}
    />,
  );
  act(() => socket.open());
  return { viki, socket, rest };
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

const railsReads = (rest: { calls: string[] }) =>
  rest.calls.filter((call) => call === "rails").length;

async function ready(rest: { calls: string[] }) {
  await waitFor(() => expect(rest.calls).toContain("rails"));
  await settled();
}

async function openChat() {
  await click(document.querySelector(`.sess[data-session-id="${VAULT_SESSION}"]`) as Element);
}

async function railTab(name: string): Promise<HTMLElement> {
  const tablist = () => screen.queryByRole("tablist", { name: "Right sidebar" });
  if (!tablist()) await click(screen.getByRole("button", { name: "VIKI panel" }));
  const tab = within(tablist() as HTMLElement).getByRole("tab", { name });
  await click(tab);
  const panel = document.getElementById(tab.getAttribute("aria-controls") ?? "");
  if (!panel) throw new Error(`no panel for ${name}`);
  return panel;
}

let seq = 0;
function frame<K extends keyof EventMap>(type: K, data: EventMap[K]): Envelope {
  seq += 1;
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    type,
    session_id: VAULT_SESSION,
    seq,
    data,
  } as Envelope;
}

const done = () =>
  frame("turn.done", { status: "success", usage: USAGE, context_percent: null, duration_ms: 1 });

/** One finished turn, whose id is the reply cue App reads. */
async function reply(socket: { receive: (m: unknown) => void }, id: string) {
  await act(async () => {
    socket.receive(frame("turn.started", { turn_id: id }));
    socket.receive(done());
  });
  await settled();
}

/** A turn of this chat that edited `path`. */
async function editTurn(socket: { receive: (m: unknown) => void }, path: string) {
  await act(async () => {
    socket.receive(frame("turn.started", { turn_id: "t1" }));
    socket.receive(
      frame("tool.started", {
        block_id: "b1",
        tool: "Edit",
        row: { head: "Edit", rest: path, tail: "" },
        parent_id: "",
        artifact: {
          artifact_id: "b1",
          kind: "file",
          operation: "edit",
          path,
          path_state: "workspace_relative",
        },
      }),
    );
    socket.receive(
      frame("tool.done", {
        block_id: "b1",
        is_error: false,
        summary: "edited",
        preview: "",
        tail: "",
        artifact: {
          artifact_id: "b1",
          observation: "result",
          byte_size: 1,
          sha256: "",
          preview: "",
          truncated: false,
          source_revision: "",
          detail_ref: null,
        },
      }),
    );
    socket.receive(done());
  });
  await settled();
}

const destination = (name: string) =>
  within(screen.getByRole("navigation", { name: "Destinations" })).getByRole("button", { name });

test("the vault Overview tab lists the changed notes, marks the ones this chat changed and counts the rest", async () => {
  const { socket, rest } = mount();
  await ready(rest);
  await openChat();
  await editTurn(socket, NOTE);
  const work = await railTab("Overview");

  expect(within(work).getByText("Uncommitted changes")).toBeTruthy();
  expect(within(work).getByText("main · last commit 2h ago")).toBeTruthy();
  expect(within(work).getByText("Deny rules hold.md")).toBeTruthy();
  expect(within(work).getByText("Old claim.md")).toBeTruthy();
  // The note this chat edited has the dot; the others do not.
  const dots = within(work).getAllByRole("img", { name: "Changed in this chat" });
  expect(dots).toHaveLength(1);
  expect(dots[0]?.closest(".work-row")?.textContent).toContain("Deny rules hold.md");
  // Git counts five, three are listed.
  expect(within(work).getByText("2 more not listed")).toBeTruthy();
  // The tiles stay, and the "N uncommitted" fallback is not drawn beside the real section.
  expect(work.querySelector(".tile")).not.toBeNull();
  expect(work.textContent).not.toContain("uncommitted");
});

test("a changed note opens in Vault, and a deleted note has nothing to open", async () => {
  const { rest } = mount();
  await ready(rest);
  await openChat();
  const work = await railTab("Overview");
  const deleted = within(work).getByText("Old claim.md").closest(".work-row");
  expect(deleted?.tagName).toBe("LI");

  await click(within(work).getByText("Deny rules hold.md"));
  expect(destination("Vault").getAttribute("aria-current")).toBe("page");
});

test("a changed folder opens the Vault folder", async () => {
  const { rest } = mount();
  await ready(rest);
  await openChat();
  const work = await railTab("Overview");
  await click(within(work).getByTitle("Open the folder"));
  expect(destination("Vault").getAttribute("aria-current")).toBe("page");
});

test("a vault whose changed list is missing keeps the uncommitted count", async () => {
  const { changes: _changes, ...without } = railsJson();
  const { rest } = mount(without);
  await ready(rest);
  await openChat();
  const work = await railTab("Overview");
  expect(within(work).queryByText("Uncommitted changes")).toBeNull();
  expect(within(work).getByText("5 uncommitted")).toBeTruthy();
});

test("Shared projects lists each shared project with its worktrees and opens it in Projects", async () => {
  const { rest } = mount();
  await ready(rest);
  await openChat();
  const work = await railTab("Overview");
  expect(within(work).getByText("Shared projects")).toBeTruthy();
  const row = within(work).getByTitle("Open in Projects");
  expect(row.textContent).toContain("app");
  expect(row.textContent).toContain("1 worktree");
  await click(row);
  expect(destination("Projects").getAttribute("aria-current")).toBe("page");
  expect(screen.getByRole("region", { name: "app" })).toBeTruthy();
});

test("a setting that repeats a project id draws one row for it", async () => {
  const { rest } = mount(railsJson(), [CODE_ID, CODE_ID]);
  await ready(rest);
  await openChat();
  const work = await railTab("Overview");
  expect(within(work).getAllByTitle("Open in Projects")).toHaveLength(1);
});

test("a landed reply reads the rails again only while the Overview tab is shown", async () => {
  const { socket, rest } = mount();
  await ready(rest);
  await openChat();
  await railTab("Home");

  // The rest store reads the rails once when a turn ends, whatever tab is in front. The Overview tab's
  // own read is the one on top of that, so a reply costs one read with Home selected and two with
  // Overview shown.
  const before = railsReads(rest);
  await reply(socket, "t1");
  expect(railsReads(rest) - before).toBe(1);

  // Selecting Overview, and the render that follows, read nothing.
  const opening = railsReads(rest);
  await railTab("Overview");
  expect(railsReads(rest)).toBe(opening);

  await reply(socket, "t2");
  expect(railsReads(rest) - opening).toBe(2);
});

test("the Overview tab reopens a note edited in this vault chat, even after a commit", async () => {
  const { socket, rest } = mount(
    railsJson({
      changes: { paths: [], truncated: false },
      git: { ...railsJson().git, dirty: 0 },
    }),
  );
  await ready(rest);
  await openChat();
  await editTurn(socket, NOTE);
  const work = await railTab("Overview");
  expect(within(work).getByText("No pending changes")).toBeTruthy();
  expect(within(work).getByText("Notes in this chat")).toBeTruthy();
  await click(within(work).getByRole("button", { name: /Deny rules hold.*Edited/ }));
  expect(destination("Vault").getAttribute("aria-current")).toBe("page");
});

test("missing vault counts stay distinct from zero, and the folders are still accessible", async () => {
  const { rest } = mount(railsJson({ counts_state: "error" }));
  await ready(rest);
  await openChat();
  const work = await railTab("Overview");
  expect(work.querySelectorAll(".tile-hot")).toHaveLength(0);
  expect(within(work).getAllByText("Count unavailable")).toHaveLength(3);
  expect(
    within(work).getByText(/Folder counts unavailable.*large.*slow.*next refresh/),
  ).toBeTruthy();
  expect(within(work).queryByText("Open inbox")).toBeNull();
  await click(within(work).getByRole("button", { name: "Browse vault" }));
  expect(destination("Vault").getAttribute("aria-current")).toBe("page");
});
