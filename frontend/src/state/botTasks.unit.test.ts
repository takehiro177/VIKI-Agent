// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { BotRow } from "../clients/messaging/botsApi";
import { blankProfileDocument } from "../clients/profiles/profileApi";
import type {
  PreparedProfilePreview,
  ProfileLaunchApi,
} from "../clients/profiles/profileLaunchApi";
import { startTaskThreads, type TaskThreadDeps } from "./botTasks";
import type { EditorEntry } from "./editors";

const AT = "2026-10-01T00:00:00.000Z";

function bot(overrides: Partial<BotRow> = {}): BotRow {
  return {
    bot_id: "00000000-0000-4000-8000-000000000001",
    profile_id: "00000000-0000-4000-8000-000000000011",
    workspace_id: "00000000-0000-4000-8000-000000000090",
    chat_session_id: "00000000-0000-4000-8000-000000000021",
    state_revision: 1,
    created_at: AT,
    updated_at: AT,
    profile: {
      revision: 1,
      archived: false,
      identity: { ...blankProfileDocument().identity, name: "Bot 1" },
    },
    workspace: { name: "Example vault", policy: "ordinary", active: true },
    chat: { profile_revision: 1, started: false, archived: false },
    routine_ids: [],
    delivery: { enabled: false, available: false, reason: "off" },
    latest_delivery: null,
    ...overrides,
  };
}

function preview(
  sessionId: string,
  b: BotRow,
  overrides: Partial<PreparedProfilePreview> = {},
): PreparedProfilePreview {
  return {
    launchable: true,
    fields: [],
    blockers: [],
    warnings: [],
    prefs: { mode: "default", effort: "high", model: null },
    session_id: sessionId,
    profile_id: b.profile_id,
    profile_revision: b.profile?.revision ?? 1,
    generation: null,
    workspace_id: b.workspace_id,
    workspace_revision: 1,
    policy: "ordinary",
    policy_revision: 1,
    settings_revision: 0,
    runtime: "claude",
    capability_key: "a".repeat(64),
    draft: { key: sessionId, revision: 0, text: "", saved_at: null, attachments: [] },
    ...overrides,
  };
}

function entry(overrides: Partial<EditorEntry> & { key: string }): EditorEntry {
  return {
    text: "",
    attachments: [],
    selectionStart: 0,
    selectionEnd: 0,
    revision: 1,
    savedAt: null,
    status: "saved",
    conflictRevision: null,
    conflictDraft: null,
    error: null,
    pendingCommand: null,
    lastReceipt: null,
    acceptedUncleared: false,
    backupKey: null,
    submitting: false,
    dispatchRefusal: null,
    ...overrides,
  };
}

function receipt(
  sessionId: string,
  generation: string,
  state: "accepted" | "dispatching" | "unknown" | "not_dispatched" = "accepted",
) {
  return {
    command_id: crypto.randomUUID(),
    session_id: sessionId,
    generation,
    draft_revision: 1,
    state,
    reason: "",
    created_at: AT,
    updated_at: AT,
    bytes: 0,
  };
}

function setup(b: BotRow) {
  const sessions: string[] = [];
  const prepare = vi.fn<ProfileLaunchApi["prepare"]>(async (_profileId, _commandId, sessionId) => {
    sessions.push(sessionId);
    return preview(sessionId, b);
  });
  const openExistingSession = vi.fn((_sessionId: string) => {});
  const prepareTarget = vi.fn(async (sessionId: string) => ({
    session_id: sessionId,
    generation: "g1",
  }));
  const editorEntries = new Map<string, EditorEntry>();
  const ensure = vi.fn(async (key: string) => {
    if (!editorEntries.has(key)) editorEntries.set(key, entry({ key }));
  });
  const edit = vi.fn((key: string, text: string) => {
    editorEntries.set(key, { ...(editorEntries.get(key) ?? entry({ key })), text });
  });
  const submit = vi.fn(async (key: string, generation: string, _text: string) =>
    receipt(key, generation),
  );
  const onPrepared = vi.fn();
  const deps: TaskThreadDeps = {
    launch: { prepare },
    actions: { openExistingSession, prepareTarget },
    editors: {
      ensure,
      edit,
      submit,
      getSnapshot: () => ({ selectedKey: null, editors: Object.fromEntries(editorEntries) }),
    },
    onPrepared,
  };
  return {
    deps,
    prepare,
    openExistingSession,
    prepareTarget,
    editorEntries,
    ensure,
    edit,
    submit,
    onPrepared,
    sessions,
  };
}

describe("startTaskThreads", () => {
  it("starts one fresh thread per message, in order", async () => {
    const b = bot();
    const { deps, prepare, openExistingSession, onPrepared, submit, sessions } = setup(b);
    const result = await startTaskThreads(
      deps,
      b,
      ["one", "two", "three"],
      new AbortController().signal,
    );
    expect(result).toEqual({ started: sessions, failed: null });
    expect(sessions).toHaveLength(3);
    expect(new Set(sessions).size).toBe(3);
    expect(prepare).toHaveBeenCalledTimes(3);
    expect(openExistingSession).toHaveBeenCalledTimes(3);
    expect(onPrepared).toHaveBeenCalledTimes(3);
    expect(submit.mock.calls.map((call) => call[2])).toEqual(["one", "two", "three"]);
  });

  it("stops at a blocked preview, keeping the thread already started", async () => {
    const b = bot();
    const { deps, prepare, sessions } = setup(b);
    prepare.mockImplementationOnce(async (_profileId, _commandId, sessionId) => {
      sessions.push(sessionId);
      return preview(sessionId, b);
    });
    prepare.mockImplementationOnce(async (_profileId, _commandId, sessionId) =>
      preview(sessionId, b, { launchable: false, blockers: ["needs_review"] }),
    );
    const result = await startTaskThreads(
      deps,
      b,
      ["one", "two", "three"],
      new AbortController().signal,
    );
    expect(result).toEqual({ started: [sessions[0]], failed: "launch_blocked" });
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it("stops before doing anything once the signal is aborted", async () => {
    const b = bot();
    const { deps, prepare } = setup(b);
    const controller = new AbortController();
    controller.abort();
    const result = await startTaskThreads(deps, b, ["one"], controller.signal);
    expect(result).toEqual({ started: [], failed: "cancelled" });
    expect(prepare).not.toHaveBeenCalled();
  });

  it("refuses to send over a draft that already holds unsent text", async () => {
    const b = bot();
    const { deps, editorEntries, ensure } = setup(b);
    ensure.mockImplementation(async (key: string) => {
      editorEntries.set(key, entry({ key, text: "already typing" }));
    });
    const result = await startTaskThreads(deps, b, ["one"], new AbortController().signal);
    expect(result).toEqual({ started: [], failed: "draft_exists" });
  });

  it("reports not_sent when the receipt never dispatches", async () => {
    const b = bot();
    const { deps, submit } = setup(b);
    submit.mockImplementation(async (key: string, generation: string) =>
      receipt(key, generation, "not_dispatched"),
    );
    const result = await startTaskThreads(deps, b, ["one"], new AbortController().signal);
    expect(result).toEqual({ started: [], failed: "not_sent" });
  });

  it("uses a given session id for its message, in order, instead of a random one", async () => {
    const b = bot();
    const { deps, prepare, submit } = setup(b);
    const claimed = [
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
    ];
    const result = await startTaskThreads(
      deps,
      b,
      ["one", "two"],
      new AbortController().signal,
      claimed,
    );
    expect(result).toEqual({ started: claimed, failed: null });
    expect(prepare.mock.calls.map((call) => call[2])).toEqual(claimed);
    expect(submit.mock.calls.map((call) => call[0])).toEqual(claimed);
  });

  it("falls back to a random session id past the end of a shorter sessionIds", async () => {
    const b = bot();
    const { deps, sessions } = setup(b);
    const claimed = ["33333333-3333-4333-8333-333333333333"];
    const result = await startTaskThreads(
      deps,
      b,
      ["one", "two"],
      new AbortController().signal,
      claimed,
    );
    expect(result).toEqual({ started: sessions, failed: null });
    expect(sessions).toEqual([claimed[0], sessions[1]]);
    expect(sessions[1]).not.toBe(claimed[0]);
  });

  it("runs beforeSend for the session after the draft is set and before it is submitted", async () => {
    const b = bot();
    const { deps, edit, submit } = setup(b);
    const beforeSend = vi.fn(async (_sessionId: string) => {});
    const result = await startTaskThreads(
      { ...deps, beforeSend },
      b,
      ["one"],
      new AbortController().signal,
    );
    expect(result.failed).toBeNull();
    expect(beforeSend).toHaveBeenCalledWith(result.started[0]);
    const order = (fn: { mock: { invocationCallOrder: number[] } }) =>
      fn.mock.invocationCallOrder[0] ?? 0;
    expect(order(edit)).toBeLessThan(order(beforeSend));
    expect(order(beforeSend)).toBeLessThan(order(submit));
  });

  it("sends nothing and fails unavailable when beforeSend throws", async () => {
    const b = bot();
    const { deps, submit } = setup(b);
    const beforeSend = vi.fn(async (_sessionId: string) => {
      throw new Error("bind refused");
    });
    const result = await startTaskThreads(
      { ...deps, beforeSend },
      b,
      ["one", "two"],
      new AbortController().signal,
    );
    expect(result).toEqual({ started: [], failed: "unavailable" });
    expect(beforeSend).toHaveBeenCalledTimes(1);
    expect(submit).not.toHaveBeenCalled();
  });

  it("keeps generating random session ids when sessionIds is not given at all", async () => {
    const b = bot();
    const { deps, sessions } = setup(b);
    const result = await startTaskThreads(deps, b, ["one", "two"], new AbortController().signal);
    expect(result).toEqual({ started: sessions, failed: null });
    expect(new Set(sessions).size).toBe(2);
  });
});
