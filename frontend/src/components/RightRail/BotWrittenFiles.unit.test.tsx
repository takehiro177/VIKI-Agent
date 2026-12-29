import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { afterEach, describe, expect, type Mock, test, vi } from "vitest";
import type { BotFiles, BotWrittenFile } from "../../clients/messaging/botsApi";
import { publishSourcesEnv, resetSourcesEnv, type SourcesEnv } from "../Sources/sourcesEnv";
import { BotWrittenFiles, type BotWrittenFilesProps } from "./BotWrittenFiles";

afterEach(() => {
  cleanup();
  resetSourcesEnv();
});

const NOW = new Date(2026, 11, 4, 12, 0, 0).getTime();
const AT = new Date(NOW - 60_000).toISOString();
const BOT = "00000000-0000-4000-8000-000000000001";
const OTHER_BOT = "00000000-0000-4000-8000-000000000002";
const CHAT = "00000000-0000-4000-8000-0000000000a1";
const OTHER_CHAT = "00000000-0000-4000-8000-0000000000a2";

function row(over: Partial<BotWrittenFile> = {}): BotWrittenFile {
  return {
    place: "vault",
    path: "30-knowledge/Note one.md",
    folder: null,
    at: AT,
    session_id: OTHER_CHAT,
    title: null,
    writes: 1,
    ...over,
  };
}

function answer(files: BotWrittenFile[], over: Partial<BotFiles> = {}): BotFiles {
  return {
    bot_id: BOT,
    files,
    state: "ready",
    reason: "",
    agents: over.reason === "agent_chats" ? ["codex"] : [],
    scanned: 1,
    total: 1,
    ...over,
  };
}

function env(
  workspaceId: string | undefined,
): SourcesEnv & { openNote: Mock<(ref: string) => void> } {
  return {
    workspaceId,
    inVault: () => true,
    openNote: vi.fn<(ref: string) => void>(),
    openFolder: vi.fn(),
    openUrl: vi.fn(),
  };
}

interface Call {
  botId: string;
  signal: AbortSignal | undefined;
  resolve: (value: BotFiles) => void;
  reject: (error: unknown) => void;
}

function pendingApi() {
  const calls: Call[] = [];
  const files = vi.fn(
    (botId: string, signal?: AbortSignal) =>
      new Promise<BotFiles>((resolve, reject) => {
        calls.push({ botId, signal, resolve, reject });
      }),
  );
  return { api: { files }, files, calls };
}

function answering(result: BotFiles | Error) {
  const files = vi.fn(async (_botId: string, _signal?: AbortSignal) => {
    if (result instanceof Error) throw result;
    return result;
  });
  return { api: { files }, files };
}

function props(over: Partial<BotWrittenFilesProps> & Pick<BotWrittenFilesProps, "botsApi">) {
  return {
    active: true,
    botId: BOT,
    botName: "Ada",
    botWorkspaceId: "ws-1",
    chatId: CHAT,
    refreshKey: "k0",
    nowMs: NOW,
    onOpenSession: vi.fn(),
    ...over,
  } satisfies BotWrittenFilesProps;
}

async function show(p: BotWrittenFilesProps) {
  const view = render(<BotWrittenFiles {...p} />);
  await act(async () => {});
  return view;
}

describe("reads", () => {
  test("nothing is read while inactive, and the read starts when it becomes active", async () => {
    const { api, files } = answering(answer([]));
    const p = props({ botsApi: api, active: false });
    const view = await show(p);
    expect(files).not.toHaveBeenCalled();
    view.rerender(<BotWrittenFiles {...p} active />);
    await act(async () => {});
    expect(files).toHaveBeenCalledTimes(1);
    expect(files.mock.calls[0]?.[0]).toBe(BOT);
  });

  test("a new Bot, a new refreshKey and Retry each read again; the earlier read is aborted", async () => {
    const { api, calls } = pendingApi();
    const p = props({ botsApi: api });
    const view = render(<BotWrittenFiles {...p} />);
    expect(calls).toHaveLength(1);
    view.rerender(<BotWrittenFiles {...p} refreshKey="k1" />);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.signal?.aborted).toBe(true);
    expect(calls[1]?.signal?.aborted).toBe(false);
    view.rerender(<BotWrittenFiles {...p} refreshKey="k1" botId={OTHER_BOT} />);
    expect(calls).toHaveLength(3);
    expect(calls[2]?.botId).toBe(OTHER_BOT);
    expect(calls[1]?.signal?.aborted).toBe(true);
    await act(async () => calls[2]?.reject(new Error("boom")));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(calls).toHaveLength(4);
  });

  test("unmounting aborts the read, and an aborted read changes nothing on screen", async () => {
    const { api, calls } = pendingApi();
    const view = render(<BotWrittenFiles {...props({ botsApi: api })} />);
    const first = calls[0];
    view.unmount();
    expect(first?.signal?.aborted).toBe(true);
    await act(async () => first?.resolve(answer([row()])));
    expect(screen.queryByText("Note one.md")).toBeNull();
  });

  test("a late answer of an aborted read never replaces the newer one", async () => {
    const { api, calls } = pendingApi();
    const p = props({ botsApi: api });
    const view = render(<BotWrittenFiles {...p} />);
    view.rerender(<BotWrittenFiles {...p} refreshKey="k1" />);
    await act(async () => calls[1]?.resolve(answer([row({ path: "new.md" })])));
    await act(async () => calls[0]?.resolve(answer([row({ path: "old.md" })])));
    expect(screen.getByText("new.md")).toBeTruthy();
    expect(screen.queryByText("old.md")).toBeNull();
  });

  test("a new Bot never shows the old Bot's rows or chat buttons while its own read is pending", async () => {
    const { api, calls } = pendingApi();
    const p = props({ botsApi: api });
    // The read effect clears the old rows one commit late; a layout effect of a sibling runs in the
    // commit that paints the new props, before that passive effect, so it sees the paint in between.
    const painted: string[] = [];
    function Probe() {
      useLayoutEffect(() => {
        painted.push(document.body.textContent ?? "");
      });
      return null;
    }
    const tree = (botId: string, botName: string) => (
      <>
        <BotWrittenFiles {...p} botId={botId} botName={botName} />
        <Probe />
      </>
    );
    const view = render(tree(BOT, "Ada"));
    await act(async () => calls[0]?.resolve(answer([row({ title: "Old chat" })])));
    expect(screen.getByRole("button", { name: "Old chat" })).toBeTruthy();
    painted.length = 0;
    view.rerender(tree(OTHER_BOT, "Bea"));
    expect(calls).toHaveLength(2);
    expect(painted.length).toBeGreaterThan(0);
    for (const text of painted) {
      expect(text).not.toContain("Note one.md");
      expect(text).not.toContain("Old chat");
    }
    expect(screen.getByText("Reading what Bea wrote…")).toBeTruthy();
  });

  test("rows stay on screen while a re-read of the same Bot runs", async () => {
    const { api, calls } = pendingApi();
    const p = props({ botsApi: api });
    const view = render(<BotWrittenFiles {...p} />);
    await act(async () => calls[0]?.resolve(answer([row()])));
    view.rerender(<BotWrittenFiles {...p} refreshKey="k1" />);
    expect(calls).toHaveLength(2);
    expect(screen.getByText("Note one.md")).toBeTruthy();
    expect(screen.queryByText("Reading what Ada wrote…")).toBeNull();
  });
});

describe("states", () => {
  test("loading, then rows under a section titled with the Bot's name", async () => {
    const { api, calls } = pendingApi();
    render(<BotWrittenFiles {...props({ botsApi: api })} />);
    expect(screen.getByText("Written by Ada")).toBeTruthy();
    expect(screen.getByText("Reading what Ada wrote…")).toBeTruthy();
    await act(async () => calls[0]?.resolve(answer([row()])));
    expect(screen.queryByText("Reading what Ada wrote…")).toBeNull();
    expect(screen.getByText("Note one.md")).toBeTruthy();
    expect(screen.getByText("Today")).toBeTruthy();
  });

  test("error shows its sentence and Retry reads again", async () => {
    const { api, files } = answering(new Error("x"));
    await show(props({ botsApi: api }));
    expect(screen.getByText("Could not read what Ada wrote.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await act(async () => {});
    expect(files).toHaveBeenCalledTimes(2);
  });

  test("empty", async () => {
    await show(props({ botsApi: answering(answer([])).api }));
    expect(screen.getByText("Ada has not written any files yet.")).toBeTruthy();
  });

  test.each([
    ["agent_chats", "Files written in Codex chats are not listed."],
    ["read_failed", "A chat could not be read."],
  ] as const)(
    "a Bot whose chats were left out (%s) is not said to have written nothing",
    async (reason, text) => {
      await show(props({ botsApi: answering(answer([], { state: "partial", reason })).api }));
      expect(screen.queryByText("Ada has not written any files yet.")).toBeNull();
      expect(screen.getByText(text)).toBeTruthy();
    },
  );

  test.each([
    ["time_budget", "Time ran out: from 3 of 7 chats."],
    ["scan_budget", "From 3 of 7 chats: the rest are too large to read now."],
    ["agent_chats", "Files written in Codex chats are not listed."],
    ["chat_cap", "From the main chat and the newest 50 threads."],
    ["file_budget", "Long chats were read from their newest part only."],
    ["row_cap", "The newest 100 files."],
    ["response_budget", "Only the newest files fit."],
    ["read_failed", "A chat could not be read."],
  ] as const)("partial %s reads in words", async (reason, text) => {
    await show(
      props({
        botsApi: answering(answer([row()], { state: "partial", reason, scanned: 3, total: 7 })).api,
      }),
    );
    expect(screen.getByText(text)).toBeTruthy();
  });

  test("names every omitted agent by its label", async () => {
    const omitted = answer([], {
      state: "partial",
      reason: "agent_chats",
      agents: ["claude", "codex"],
    });
    await show(props({ botsApi: answering(omitted).api }));
    expect(
      screen.getByText("Files written in Claude Code and Codex chats are not listed."),
    ).toBeTruthy();
  });

  test("a ready answer shows no partial sentence", async () => {
    await show(props({ botsApi: answering(answer([row()])).api }));
    expect(document.querySelector(".bot-written-partial")).toBeNull();
  });
});

describe("rows", () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => row({ path: `notes/file-${i}.txt` }));

  test("five rows, then Show N more reveals the rest", async () => {
    await show(props({ botsApi: answering(answer(many(8))).api }));
    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: "Show 3 more" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(8);
    expect(screen.queryByRole("button", { name: /Show \d+ more/ })).toBeNull();
  });

  test("six rows show all six", async () => {
    await show(props({ botsApi: answering(answer(many(6))).api }));
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
    expect(screen.queryByRole("button", { name: /Show \d+ more/ })).toBeNull();
  });

  test("a row shows the name, the folder and the time; groups follow the day", async () => {
    const old = new Date(NOW - 3 * 86_400_000).toISOString();
    await show(
      props({
        botsApi: answering(
          answer([
            row({ place: "folder", folder: "code-wt", path: "src/app/main.py" }),
            row({ path: "a.txt", at: old }),
          ]),
        ).api,
      }),
    );
    expect(screen.getByText("main.py")).toBeTruthy();
    expect(screen.getByText("code-wt/src/app")).toBeTruthy();
    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.getByText(/^\d{4}-\d{2}-\d{2}$/)).toBeTruthy();
  });
});

describe("clicks", () => {
  test("the chat in front reads 'this chat' and is not a button", async () => {
    await show(props({ botsApi: answering(answer([row({ session_id: CHAT })])).api }));
    expect(screen.getByText("this chat")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Main chat" })).toBeNull();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  test("another chat's name opens that chat; null reads Main chat, empty reads New thread", async () => {
    const onOpenSession = vi.fn();
    const second = "00000000-0000-4000-8000-0000000000a3";
    const third = "00000000-0000-4000-8000-0000000000a4";
    await show(
      props({
        onOpenSession,
        botsApi: answering(
          answer([
            row({ path: "1.txt", session_id: OTHER_CHAT, title: null }),
            row({ path: "2.txt", session_id: second, title: "" }),
            row({ path: "3.txt", session_id: third, title: "Plan the launch" }),
          ]),
        ).api,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Main chat" }));
    fireEvent.click(screen.getByRole("button", { name: "New thread" }));
    fireEvent.click(screen.getByRole("button", { name: "Plan the launch" }));
    expect(onOpenSession.mock.calls.map((c) => c[0])).toEqual([OTHER_CHAT, second, third]);
  });

  test("a vault note opens through the sources env only in the Bot's own vault", async () => {
    const mine = env("ws-1");
    publishSourcesEnv(mine);
    await show(props({ botsApi: answering(answer([row()])).api }));
    fireEvent.click(screen.getByRole("button", { name: "Note one.md" }));
    expect(mine.openNote).toHaveBeenCalledWith("30-knowledge/Note one.md");
  });

  test("a note of another vault is plain text and opens nothing", async () => {
    const elsewhere = env("ws-2");
    publishSourcesEnv(elsewhere);
    await show(props({ botsApi: answering(answer([row()])).api }));
    expect(screen.queryByRole("button", { name: "Note one.md" })).toBeNull();
    expect(screen.getByText("Note one.md")).toBeTruthy();
    expect(elsewhere.openNote).not.toHaveBeenCalled();
  });

  test("without a sources env the note is plain text", async () => {
    await show(props({ botsApi: answering(answer([row()])).api }));
    expect(screen.queryByRole("button", { name: "Note one.md" })).toBeNull();
  });

  test("only a vault .md or .markdown row is a button; folder, outside and other files are text", async () => {
    publishSourcesEnv(env("ws-1"));
    await show(
      props({
        botsApi: answering(
          answer([
            row({ path: "a.markdown" }),
            row({ path: "b.py" }),
            row({ place: "folder", folder: "code", path: "c.md" }),
            row({ place: "outside", path: "D:\\x\\d.md" }),
          ]),
        ).api,
      }),
    );
    expect(screen.getByRole("button", { name: "a.markdown" })).toBeTruthy();
    for (const name of ["b.py", "c.md", "d.md"])
      expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.getByText("d.md")).toBeTruthy();
  });

  test("names render as text, never as markup", async () => {
    await show(
      props({
        botsApi: answering(answer([row({ path: "x/<img src=x>.txt", title: "<b>t</b>" })])).api,
      }),
    );
    expect(screen.getByText("<img src=x>.txt")).toBeTruthy();
    expect(screen.getByText("<b>t</b>")).toBeTruthy();
    expect(document.querySelector("img, b")).toBeNull();
  });
});
