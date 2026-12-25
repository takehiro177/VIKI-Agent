/**
 * The chat row's menu actions as the user meets them: selecting turns to export is a mode with a
 * visible way out, the tools panel closes from itself, and an armed fork can be cancelled.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { CodeApi } from "../../clients/code/codeApi";
import type { ChatArchivesApi } from "../../clients/conversations/chatArchivesApi";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import type { AssetsApi } from "../../clients/media/assetsApi";
import type { VaultExcerptPart } from "../../state/excerptApi";
import { serializeLayout } from "../../state/paneFormat";
import { moveTab, openFile, openTab, type PaneLayout, singlePane } from "../../state/panes";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import type { VaultApi } from "../../state/vaultApi";
import { type FakeDurable, fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";
import type { Attachment } from "../../turnInput";

// Stands in for the vault view's Attach excerpt, so no vault has to be read.
vi.mock("../../components/VaultBrowser/VaultBrowser", () => ({
  VaultBrowser: ({ onAttachExcerpt }: { onAttachExcerpt?: (part: VaultExcerptPart) => void }) => (
    <button
      type="button"
      onClick={() =>
        onAttachExcerpt?.({
          kind: "vault_excerpt",
          vault_id: "55555555-5555-4555-8555-555555555555",
          ref: "notes/example.md",
          start_line: 1,
          end_line: 1,
          sha256: "e".repeat(64),
        })
      }
    >
      Attach test excerpt
    </button>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

const CHAT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const W = "55555555-5555-4555-8555-555555555555";
const AT = "2026-09-25T00:00:00.000Z";
const USAGE = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 };
const DONE = { status: "success", usage: USAGE, context_percent: null, duration_ms: 1 };
const archives: ChatArchivesApi = {
  list: async () => [],
  get: () => new Promise(() => {}),
  save: async () => {},
  remove: async () => {},
};
const assets: AssetsApi = {
  upload: () => new Promise(() => {}),
  read: () => new Promise(() => {}),
};

// The export row action is part of session organization, so these chats have it.
const organization: SessionMetadataApi = {
  list: async () => [],
  patch: () => new Promise(() => {}),
  remove: () => new Promise(() => {}),
};

function codeProps() {
  const folder = workspaceFixture({ workspace_id: W, kind: "code", name: "Alpha" });
  const shell = fakeShellApi({
    settings: settingsFixture({ "onboarding.completed": true }),
    capabilities: capabilitiesFixture({
      workspace: {
        shared_scratch: false,
        chat_only: false,
        active: {
          id: W,
          kind: "code",
          name: "Alpha",
          policy: "ordinary",
          layout: "unknown",
          source: "created",
          aliased: false,
          root_available: true,
        },
      },
    }),
    workspaces: { ...listingFixture([folder]), active_id: W, chat_only: false },
  });
  const codeApi: CodeApi = {
    tree: async (_id, path) => ({ path, entries: [], truncated: false }),
    file: async (_id, path) => ({
      path,
      size: 10,
      sha256: "a".repeat(64),
      encoding: "utf-8",
      newline: "lf",
      text: "first line",
      reason: null,
    }),
    changes: () => new Promise(() => {}),
    diff: () => new Promise(() => {}),
    search: () => new Promise(() => {}),
    save: () => new Promise(() => {}),
  };
  return { shell, codeApi };
}

/** A viewport `width` wide for the layout hook, which jsdom cannot measure. */
function stubWidth(width: number): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: width >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? Infinity),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

/** The chat, and a.ts in a pane beside it or in the chat's own strip behind the chat. */
function chatAndFile(where: "beside" | "strip" = "beside"): PaneLayout {
  const layout = openFile(openTab(singlePane(), CHAT), { workspaceId: W, ref: "a.ts" }, () => true);
  if (!layout) throw new Error("no file pane");
  const chat = { ...layout, focused: "g1" };
  if (where === "beside") return chat;
  return { ...moveTab(chat, "f1", { group: "g1", zone: "center" }), focused: "g1" };
}

function box(): HTMLTextAreaElement {
  return screen.getByLabelText<HTMLTextAreaElement>("Message");
}

/** `code` mounts a registered code folder, so a stored file tab can show its file. */
async function openChat(
  options: {
    durable?: FakeDurable;
    stored?: PaneLayout;
    code?: boolean;
    props?: Partial<ComponentProps<typeof App>>;
  } = {},
) {
  if (options.stored) sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(options.stored));
  const { viki, socket } = fakeViki();
  const rest = fakeRest({
    sessions: [
      sessionRow({ session_id: CHAT, title: "Foo" }),
      sessionRow({ session_id: "s2", title: "Bar" }),
    ],
  });
  const durable = options.durable ?? fakeDurable();
  const { container } = render(
    <App
      durable={durable}
      viki={viki}
      rest={rest}
      archives={archives}
      assets={assets}
      organization={organization}
      {...(options.code ? codeProps() : {})}
      {...options.props}
    />,
  );
  act(() => socket.open());
  const row = (id: string) =>
    waitFor(() => {
      const found = container.querySelector<HTMLElement>(`[data-session-id="${id}"]`);
      if (!found) throw new Error(`no row ${id}`);
      return found;
    });
  const choose = async (id: string) => {
    const found = await row(id);
    await act(async () => fireEvent.click(found));
  };
  const rowAction = async (name: string) => {
    const found = await row(CHAT);
    await act(async () => fireEvent.click(found.querySelector(".sess-menu") as HTMLElement));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name })));
  };
  await choose(CHAT);
  let seq = 0;
  const receive = (type: string, data: unknown) =>
    act(() =>
      socket.receive({
        v: 2,
        generation: GENERATION,
        request_id: "",
        type,
        session_id: CHAT,
        seq: ++seq,
        data,
      } as never),
    );
  const turn = (text: string, finished = true) => {
    receive("user.message", { text, command: "", at: AT });
    if (finished) receive("turn.done", DONE);
  };
  const interrupts = () => socket.sent.filter((frame) => frame.type === "turn.interrupt").length;
  return { container, socket, turn, rowAction, choose, interrupts, durable };
}

const bar = () => screen.queryByRole("region", { name: "Selection" });
const ticks = () =>
  screen.queryAllByRole<HTMLInputElement>("checkbox", { name: "Select for export" });
const press = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));

test("the row menu enters selection mode, and Close selection leaves it for the message box", async () => {
  const { container, turn, rowAction } = await openChat();
  await rowAction("Select turns to export");
  turn("one");
  turn("two");
  turn("still running", false);

  expect(container.querySelector<HTMLElement>(".conversation-tools")?.hidden).toBe(true);
  expect(document.activeElement).toBe(bar());
  expect(bar()?.textContent).toContain("0 selected");
  expect(bar()?.textContent).toContain("Tick the replies to export");
  // The running turn has no checkbox.
  expect(ticks()).toHaveLength(2);
  const markdown = () =>
    within(bar() as HTMLElement).getByRole<HTMLButtonElement>("button", {
      name: "Export Markdown",
    });
  expect(markdown().disabled).toBe(true);

  await press("Select all");
  expect(bar()?.textContent).toContain("2 selected");
  expect(bar()?.textContent).not.toContain("Tick the replies");
  expect(ticks().map((tick) => tick.checked)).toEqual([true, true]);
  expect(markdown().disabled).toBe(false);

  await press("Close selection");
  expect(bar()).toBeNull();
  expect(ticks()).toHaveLength(0);
  expect(document.activeElement).toBe(box());
  await rowAction("Select turns to export");
  expect(bar()?.textContent).toContain("0 selected");
});

test("Escape in the message box leaves selection mode without stopping the reply", async () => {
  const { turn, rowAction, interrupts } = await openChat();
  await rowAction("Select turns to export");
  turn("one");
  turn("running", false);
  box().focus();

  fireEvent.keyDown(box(), { key: "Escape", isComposing: true });
  expect(bar()).not.toBeNull();
  await act(async () => fireEvent.keyDown(box(), { key: "Escape" }));
  expect(bar()).toBeNull();
  expect(interrupts()).toBe(0);
  // Outside the mode, Escape stops the reply as before.
  fireEvent.keyDown(box(), { key: "Escape" });
  expect(interrupts()).toBe(1);
});

test("Escape on a turn's checkbox leaves the mode, but an open menu keeps its Escape", async () => {
  const { turn, rowAction } = await openChat();
  await rowAction("Select turns to export");
  turn("one");

  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  await act(async () => fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" }));
  expect(bar()).not.toBeNull();

  const tick = ticks()[0] as HTMLInputElement;
  tick.focus();
  await act(async () => fireEvent.keyDown(tick, { key: "Escape" }));
  expect(bar()).toBeNull();
  expect(document.activeElement).toBe(box());
});

test("Select for export in a reply's menu shows the bar, and another chat starts clean", async () => {
  const { turn, choose } = await openChat();
  turn("one");
  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Select for export" }));
  expect(bar()?.textContent).toContain("1 selected");
  expect(ticks()[0]?.checked).toBe(true);

  await choose("s2");
  expect(bar()).toBeNull();
  await choose(CHAT);
  expect(bar()).toBeNull();
  expect(ticks()).toHaveLength(0);
});

test("the tools panel has a heading and a Close button that returns to its header button", async () => {
  const { container } = await openChat();
  const opener = screen.getByRole("button", { name: "Find, select and export (Ctrl+F)" });
  await act(async () => fireEvent.click(opener));
  expect(screen.getByRole("heading", { name: "Find, select and export" })).toBeTruthy();
  await press("Close");
  expect(container.querySelector<HTMLElement>(".conversation-tools")?.hidden).toBe(true);
  expect(document.activeElement).toBe(opener);
});

test("cancelling a fork moves its words to the empty source box", async () => {
  const { container, rowAction } = await openChat();
  await rowAction("Fork");
  expect(document.activeElement).toBe(box());
  fireEvent.change(box(), { target: { value: "for the fork" } });

  await press("Cancel");
  expect(container.querySelector(".fork-note")).toBeNull();
  await waitFor(() => expect(box().value).toBe("for the fork"));
  expect(document.activeElement).toBe(box());
});

test("cancelling a fork appends its words after the source box's own", async () => {
  const { container, rowAction } = await openChat();
  fireEvent.change(box(), { target: { value: "for the source" } });
  await rowAction("Fork");
  expect(box().value).toBe("");
  fireEvent.change(box(), { target: { value: "for the fork" } });

  await press("Cancel");
  expect(container.querySelector(".fork-note")).toBeNull();
  await waitFor(() => expect(box().value).toBe("for the source\n\nfor the fork"));
});

function picture(n: number): Attachment {
  return {
    asset_id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    media_type: "image/png",
    byte_size: 10,
    width: 1,
    height: 1,
    name: `p${n}.png`,
    modified_at: null,
    source: "picker",
  };
}

/** Drafts whose attachments are already stored: `source` in the chat's box, `fork` in any new one. */
function withPictures(source: Attachment[], fork: Attachment[]): FakeDurable {
  const durable = fakeDurable();
  const read = durable.getDraft;
  durable.getDraft = async (key) => ({
    ...(await read(key)),
    attachments: key === CHAT ? source : key === "s2" ? [] : fork,
  });
  return durable;
}

const chips = () => [...document.querySelectorAll(".attachment-item-name")];

test("cancelling a fork moves its images after the source box's own", async () => {
  const { container, rowAction } = await openChat({
    durable: withPictures([picture(1)], [picture(2)]),
  });
  await rowAction("Fork");
  await waitFor(() => expect(chips()).toHaveLength(1));

  await press("Cancel");
  expect(container.querySelector(".fork-note")).toBeNull();
  await waitFor(() => expect(chips()).toHaveLength(2));
});

test("a fork whose images would not fit the source box stays armed", async () => {
  const ten = Array.from({ length: 10 }, (_, n) => picture(n + 1));
  const { container, rowAction } = await openChat({
    durable: withPictures(ten, [picture(11)]),
  });
  await rowAction("Fork");
  await waitFor(() => expect(chips()).toHaveLength(1));

  await press("Cancel");
  expect(container.querySelector(".fork-note")).not.toBeNull();
  expect(chips()).toHaveLength(1);
  expect(screen.getByText(/The fork stays armed/)).toBeTruthy();
});

test("a fork stays armed while the source draft cannot be read", async () => {
  const durable = fakeDurable();
  const read = durable.getDraft;
  durable.getDraft = async (key) => {
    if (key === CHAT) throw new Error("offline");
    return read(key);
  };
  const { container, rowAction } = await openChat({ durable });
  await rowAction("Fork");
  fireEvent.change(box(), { target: { value: "for the fork" } });

  await press("Cancel");
  expect(container.querySelector(".fork-note")).not.toBeNull();
  expect(box().value).toBe("for the fork");
});

test("a fork being sent cannot be cancelled, and can be again when the send fails", async () => {
  const { container, socket, rowAction, durable } = await openChat();
  await rowAction("Fork");
  // The server's answer to the fork is held until the test gives it.
  const reply = socket.acknowledge.bind(socket);
  socket.acknowledge = (message, status) => {
    if (message.type !== "session.fork") reply(message, status);
  };
  fireEvent.change(box(), { target: { value: "for the fork" } });
  await act(async () => fireEvent.keyDown(box(), { key: "Enter" }));
  const fork = await waitFor(() => {
    const sent = socket.sent.find((frame) => frame.type === "session.fork");
    if (!sent) throw new Error("fork command not sent");
    return sent;
  });
  const cancel = screen.getByRole<HTMLButtonElement>("button", { name: "Cancel" });
  expect(cancel.disabled).toBe(true);
  await press("Cancel");
  expect(container.querySelector(".fork-note")).not.toBeNull();
  expect(box().value).toBe("for the fork");

  await act(async () => reply(fork, "rejected"));
  expect(durable.submissions).toHaveLength(0);
  await waitFor(() => expect(cancel.disabled).toBe(false));
  await press("Cancel");
  expect(container.querySelector(".fork-note")).toBeNull();
  await waitFor(() => expect(box().value).toBe("for the fork"));
});

test("an excerpt added while Cancel waits for the source draft moves with the words", async () => {
  const shell = fakeShellApi({
    settings: settingsFixture({ "onboarding.completed": true }),
    workspaces: { ...listingFixture([workspaceFixture()]), active_id: W, chat_only: false },
  });
  const { container, rowAction } = await openChat({
    props: {
      shell,
      vaultApi: {} as VaultApi,
      excerpts: { excerpt: () => new Promise(() => {}) },
    },
  });
  await rowAction("Fork");
  fireEvent.change(box(), { target: { value: "for the fork" } });

  // No await between these: all of them land before the source draft's load resolves.
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.click(screen.getByRole("button", { name: "Vault" }));
  fireEvent.click(screen.getByRole("button", { name: "Attach test excerpt" }));
  await act(async () => {});
  await press("Chat");

  expect(container.querySelector(".fork-note")).toBeNull();
  await waitFor(() => expect(box().value).toBe("for the fork"));
  expect(screen.getByLabelText("Excerpts to send").textContent).toContain("example.md");
});

test("Enter pressed while Cancel waits for the source draft sends the fork once", async () => {
  const { container, socket, rowAction, durable } = await openChat();
  await rowAction("Fork");
  fireEvent.change(box(), { target: { value: "for the fork" } });

  // No await between these: the send begins before the source draft's load resolves.
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  fireEvent.keyDown(box(), { key: "Enter" });
  expect(container.querySelector(".fork-note")).not.toBeNull();

  await waitFor(() => expect(durable.submissions).toHaveLength(1));
  await act(async () => {});
  expect(socket.sent.filter((frame) => frame.type === "session.fork")).toHaveLength(1);
  expect(durable.submissions).toHaveLength(1);
  await act(async () =>
    fireEvent.click(document.querySelector(`[data-session-id="${CHAT}"]`) as Element),
  );
  expect(box().value).toBe("");
});

async function selecting(options: { stored: PaneLayout; width: number }) {
  stubWidth(options.width);
  const mounted = await openChat({ stored: options.stored, code: true });
  await mounted.rowAction("Select turns to export");
  mounted.turn("one");
  await press("Select all");
  return mounted;
}

const fileTab = () =>
  act(async () => fireEvent.click(document.getElementById("session-tab-f1") as HTMLElement));
const chatTab = () =>
  act(async () => fireEvent.click(document.getElementById(`session-tab-${CHAT}`) as HTMLElement));

test("a file tab over the chat puts the selection bar away and keeps the selection", async () => {
  await selecting({ stored: chatAndFile("strip"), width: 1440 });
  await fileTab();
  await waitFor(() => expect(screen.queryByLabelText("Message")).toBeNull());
  expect(bar()).toBeNull();

  await chatTab();
  await waitFor(() => expect(bar()?.textContent).toContain("1 selected"));
});

test("a file pane beside the chat leaves the selection bar", async () => {
  await selecting({ stored: chatAndFile(), width: 1440 });
  await fileTab();
  expect(bar()?.textContent).toContain("1 selected");
});

test("Escape over the code preview closes it and keeps the selection", async () => {
  await selecting({ stored: chatAndFile(), width: 1000 });
  await fileTab();
  const preview = () => document.querySelector('[data-region="center-pane"]');
  await waitFor(() => expect(preview()?.textContent).toContain("first line"));
  expect(bar()).toBeNull();

  await act(async () => fireEvent.keyDown(document.body, { key: "Escape" }));
  expect(preview()).toBeNull();
  expect(bar()?.textContent).toContain("1 selected");
});
