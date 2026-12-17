import { afterEach, describe, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../clients/app/shellApi";
import type { WorktreeJson } from "../clients/code/rootsApi";
import { t, tf } from "../i18n/t";
import type { TerminalRow } from "./terminalProtocol";
import {
  activityOf,
  folderCaption,
  readLast,
  refusalWords,
  rememberLast,
  runInDefault,
  staleTerminalTabs,
  terminalLiveRows,
  terminalTabMark,
} from "./terminalTabs";

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

const row = (over: Partial<TerminalRow> = {}): TerminalRow => ({
  terminal_id: "T1",
  workspace_id: "A",
  worktree_id: null,
  agent: "shell",
  label: "Shell",
  title: "pwsh",
  activity: null,
  failed: false,
  exit_code: null,
  ended: false,
  created_at: "2026-01-01T00:00:00Z",
  cols: 80,
  rows: 24,
  ...over,
});

const folder = (id: string, name: string, over: Partial<WorkspaceJson> = {}) =>
  ({
    workspace_id: id,
    kind: "code",
    name,
    policy: "ordinary",
    persistent: true,
    root_available: true,
    ...over,
  }) as WorkspaceJson;

const worktree = (id: string, ws: string, branch: string, state = "ready") =>
  ({ worktree_id: id, workspace_id: ws, branch, state }) as WorktreeJson;

describe("activityOf and folderCaption", () => {
  test("ended wins, a silent row is idle", () => {
    expect(activityOf(row({ ended: true, activity: "working" }))).toBe("ended");
    expect(activityOf(row())).toBe("idle");
    expect(activityOf(row({ activity: "waiting" }))).toBe("waiting");
  });

  test("folder alone or with branch; unknown folder", () => {
    const folders = [folder("A", "Alpha")];
    const wts = [worktree("W", "A", "feat")];
    expect(folderCaption(row(), folders, wts)).toBe("Alpha");
    expect(folderCaption(row({ worktree_id: "W" }), folders, wts)).toBe("Alpha · feat");
    expect(folderCaption(row({ workspace_id: "Z" }), folders, wts)).toBe("Unknown folder");
    expect(folderCaption(row({ worktree_id: "W" }), folders, [worktree("W", "B", "other")])).toBe(
      "Alpha",
    );
  });
});

describe("staleTerminalTabs", () => {
  const tabs = { t1: "X", t2: "Y" };

  test("the first list drops every tab whose terminal is not listed", () => {
    const out = staleTerminalTabs(tabs, new Set(["X"]), new Set(), true);
    expect(out.drop).toEqual(["t2"]);
    expect([...out.seen]).toEqual(["X"]);
  });

  test("later, a tab goes only when its terminal was listed before and is gone", () => {
    const out = staleTerminalTabs(tabs, new Set(["X"]), new Set(["X", "Y"]), false);
    expect(out.drop).toEqual(["t2"]);
  });

  test("a terminal never listed yet keeps its tab", () => {
    const out = staleTerminalTabs(tabs, new Set(["X"]), new Set(["X"]), false);
    expect(out.drop).toEqual([]);
    expect(out.seen).toEqual(new Set(["X"]));
  });

  test("seen accumulates across lists and does not mutate its input", () => {
    const seen = new Set(["X"]);
    const out = staleTerminalTabs({}, new Set(["Y"]), seen, false);
    expect(out.seen).toEqual(new Set(["X", "Y"]));
    expect(seen).toEqual(new Set(["X"]));
  });
});

describe("runInDefault", () => {
  const folders = [
    folder("B", "Beta"),
    folder("A", "Alpha"),
    folder("V", "Vault", { kind: "vault" }),
  ];
  const wts = [worktree("W", "B", "feat"), worktree("N", "B", "old", "removing")];

  test("only an eligible launch vault can serve as a terminal location", () => {
    const vault = folder("V", "VIKI", { kind: "vault", policy: "protected" });
    const here = { workspaceId: "V", worktreeId: null };
    const project = { workspaceId: "B", worktreeId: "W" };
    const current = { workspace_id: "V", worktree_id: null };
    expect(runInDefault(null, null, [vault], [], "V")).toEqual(here);
    expect(runInDefault(current, project, folders, wts, "V")).toEqual(here);
    expect(runInDefault(null, project, folders, wts, "V")).toEqual(project);
    expect(runInDefault(null, here, [vault], [], "other")).toBeNull();
    for (const change of [
      { policy: "existing_readonly" },
      { bootstrap: "pending" },
      { root_available: false },
      { persistent: false },
    ] as const) {
      expect(runInDefault(null, here, [{ ...vault, ...change }], [], "V")).toBeNull();
    }
  });

  test("the chat's root wins, with its worktree when ready", () => {
    expect(
      runInDefault(
        { workspace_id: "B", worktree_id: "W" },
        { workspaceId: "A", worktreeId: null },
        folders,
        wts,
      ),
    ).toEqual({ workspaceId: "B", worktreeId: "W" });
  });

  test("a root worktree that is not ready falls back to its folder", () => {
    expect(runInDefault({ workspace_id: "B", worktree_id: "N" }, null, folders, wts)).toEqual({
      workspaceId: "B",
      worktreeId: null,
    });
  });

  test("an untrusted chat root gives way to the last place", () => {
    expect(
      runInDefault(
        { workspace_id: "V", worktree_id: null },
        { workspaceId: "B", worktreeId: "W" },
        folders,
        wts,
      ),
    ).toEqual({ workspaceId: "B", worktreeId: "W" });
  });

  test("a last place whose folder is gone gives way to the first trusted folder by name", () => {
    expect(runInDefault(null, { workspaceId: "Z", worktreeId: null }, folders, wts)).toEqual({
      workspaceId: "A",
      worktreeId: null,
    });
  });

  test("no trusted folder answers null", () => {
    expect(runInDefault(null, null, [folder("V", "Vault", { kind: "vault" })], [])).toBeNull();
    expect(runInDefault(null, null, [folder("A", "A", { root_available: false })], [])).toBeNull();
  });
});

describe("readLast and rememberLast", () => {
  test("round trip", () => {
    rememberLast({ workspaceId: "A", worktreeId: null, program: "shell" });
    expect(readLast()).toEqual({ workspaceId: "A", worktreeId: null, program: "shell" });
    expect(sessionStorage.getItem("viki.terminal.last")).toBe(
      '{"workspaceId":"A","worktreeId":null,"program":"shell"}',
    );
  });

  test.each([
    "not json",
    "42",
    "null",
    '{"workspaceId":1}',
    '{"workspaceId":"A","worktreeId":3,"program":"x"}',
  ])("a malformed value %s answers null", (value) => {
    sessionStorage.setItem("viki.terminal.last", value);
    expect(readLast()).toBeNull();
  });

  test("a throwing read answers null and a throwing write is ignored", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("full");
    });
    expect(readLast()).toBeNull();
    expect(() => rememberLast({ workspaceId: "A", worktreeId: null, program: "s" })).not.toThrow();
  });
});

describe("terminalLiveRows", () => {
  const folders = [folder("A", "Alpha")];
  const wts = [worktree("W", "A", "feat")];
  const live = (over: Partial<TerminalRow>) => {
    const [first] = terminalLiveRows([row(over)], folders, wts);
    if (!first) throw new Error("no row");
    return first;
  };

  test("maps activity and exit to a state", () => {
    expect(live({ activity: "working" }).state).toBe("working");
    expect(live({ activity: "waiting" }).state).toBe("needs");
    expect(live({ activity: "idle" }).state).toBe("ready");
    expect(live({}).state).toBe("ready");
    expect(live({ ended: true, exit_code: 0 }).state).toBe("done");
    expect(live({ ended: true, exit_code: 2 }).state).toBe("failed");
  });

  test("key, caption and the line in words", () => {
    const out = live({ worktree_id: "W", ended: true, exit_code: 2 });
    expect(out).toEqual({
      key: "terminal:T1",
      terminalId: "T1",
      agent: "shell",
      label: "Shell",
      state: "failed",
      title: "pwsh",
      caption: "Alpha · feat",
      line: tf("terminals.line.failed", { code: 2 }),
    });
    expect(live({ ended: true, exit_code: 0 }).line).toBe(tf("terminals.line.done", { code: 0 }));
    expect(live({ activity: "waiting" }).line).toBe(t("terminals.line.needs"));
  });
});

describe("terminalTabMark", () => {
  test("is the Live now state and line of the same terminal", () => {
    expect(terminalTabMark(row({ activity: "working" }), false)).toEqual({
      state: "working",
      word: t("terminals.line.working"),
    });
    expect(terminalTabMark(row({ activity: "waiting" }), false)).toEqual({
      state: "needs",
      word: t("terminals.line.needs"),
    });
    expect(terminalTabMark(row({ ended: true, exit_code: 0 }), false)).toEqual({
      state: "done",
      word: tf("terminals.line.done", { code: 0 }),
    });
    expect(terminalTabMark(row({ ended: true, exit_code: 2 }), false)).toEqual({
      state: "failed",
      word: tf("terminals.line.failed", { code: 2 }),
    });
  });

  test("a ready terminal has no mark until it prints something unseen", () => {
    expect(terminalTabMark(row({ activity: "idle" }), false)).toBeNull();
    expect(terminalTabMark(row({}), false)).toBeNull();
    // The finished mark, as a chat that finished since the user last looked gets.
    expect(terminalTabMark(row({ activity: "idle" }), true)).toEqual({
      state: "done",
      word: `${t("terminals.line.ready")}, ${t("terminals.unread")}`,
    });
  });

  test("unseen output keeps another state's shape and adds the words", () => {
    expect(terminalTabMark(row({ activity: "waiting" }), true)).toEqual({
      state: "needs",
      word: `${t("terminals.line.needs")}, ${t("terminals.unread")}`,
    });
  });
});

describe("refusalWords", () => {
  test("reads the terminals.refusal row, else the unavailable row", () => {
    expect(refusalWords("overloaded")).toBe(t("terminals.refusal.overloaded"));
    expect(refusalWords("trust_required")).toBe("Terminals start only in a trusted folder.");
    expect(refusalWords("nonsense")).toBe(t("terminals.refusal.unavailable"));
  });
});

describe("terminalLiveRows who", () => {
  test("a row carries its agent and label for the mark", () => {
    const [first] = terminalLiveRows(
      [row({ agent: "codex", label: "Codex" })],
      [folder("A", "Alpha")],
      [],
    );
    expect(first?.agent).toBe("codex");
    expect(first?.label).toBe("Codex");
  });
});
