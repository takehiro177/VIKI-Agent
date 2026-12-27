// @vitest-environment node
/**
 * needsYou.ts: the merge rules in the module's own header comment — threads, proposal
 * filtering, order and keys.
 */
import { expect, test } from "vitest";
import type { TeamThread, ThreadMember } from "./botThreads";
import type {
  ActionProposalItem,
  ChangeProposalItem,
  QuestionProposalItem,
  VaultProposalItem,
} from "./decisionsApi";
import { needsYou, threadNeedsAnswer } from "./needsYou";
import type { SkillProposalItem } from "./skillProposalsApi";

const RETRO_HASH = "a".repeat(64);

function vaultProposal(overrides: Partial<VaultProposalItem> = {}): VaultProposalItem {
  return {
    kind: "vault_proposal",
    id: "p-1",
    origin: { workspace_id: "ws-1", session_id: null },
    revision: RETRO_HASH,
    state: "open",
    attention: true,
    title: "a.md",
    ref: "a.md",
    origin_kind: "note_edit",
    base_revision: RETRO_HASH,
    text_bytes: 5,
    handed_at: null,
    created_at: "2026-10-02T03:04:05.678Z",
    ...overrides,
  };
}

function skillProposal(overrides: Partial<SkillProposalItem> = {}): SkillProposalItem {
  return {
    kind: "skill_proposal",
    id: "sk-1",
    origin: { workspace_id: "ws-1", session_id: null },
    revision: RETRO_HASH,
    state: "open",
    attention: true,
    title: "my-skill",
    name: "my-skill",
    relative_id: "skills/my-skill/SKILL.md",
    trigger: "button",
    sessions: ["11111111-1111-4111-8111-111111111111"],
    base_revision: null,
    text_bytes: 42,
    approved_at: null,
    rejected_at: null,
    reason: null,
    created_at: "2026-10-02T03:04:05.678Z",
    updated_at: "2026-10-02T03:04:05.678Z",
    ...overrides,
  };
}

function questionProposal(overrides: Partial<QuestionProposalItem> = {}): QuestionProposalItem {
  return {
    kind: "question_proposal",
    id: "qp-1",
    origin: { workspace_id: "ws-1", session_id: null },
    revision: RETRO_HASH,
    state: "open",
    attention: true,
    title: "Question change: Worth a note?",
    name: "worth_note",
    created_at: "2026-10-02T03:04:05.678Z",
    updated_at: "2026-10-02T03:04:05.678Z",
    approved_at: null,
    rejected_at: null,
    reason: null,
    ...overrides,
  };
}

function changeProposal(overrides: Partial<ChangeProposalItem> = {}): ChangeProposalItem {
  return {
    kind: "change_proposal",
    id: "ch-1",
    origin: { workspace_id: "ws-1", session_id: null },
    revision: RETRO_HASH,
    state: "open",
    attention: true,
    title: "Link a.md to b.md",
    change: "note_link",
    ref: "a.md",
    created_at: "2026-10-02T03:04:05.678Z",
    updated_at: "2026-10-02T03:04:05.678Z",
    approved_at: null,
    rejected_at: null,
    reason: null,
    ...overrides,
  };
}

function member(key: string, name: string): ThreadMember {
  return {
    key,
    name,
    profileId: `profile-${key}`,
    identity: null,
    bot: null,
    seat: null,
    enabled: true,
    sessionId: null,
  };
}

function thread(overrides: Partial<TeamThread> = {}): TeamThread {
  return {
    id: "th-1",
    workspaceId: "ws-1",
    title: "Ship the rail section",
    members: [member("m1", "Researcher")],
    messages: [],
    phase: "paused",
    note: "bots.thread.waiting",
    noteBot: "m1",
    activeMember: null,
    draft: "",
    ...overrides,
  };
}

function baseInput(
  overrides: Partial<Parameters<typeof needsYou>[0]> = {},
): Parameters<typeof needsYou>[0] {
  return {
    workspaceId: null,
    proposals: [],
    ...overrides,
  };
}

// --- threads: active vault, paused and noted ----------------------------------------------------

test.each(["bots.thread.waiting", "bots.thread.noResult", "bots.thread.verifierFailed"] as const)(
  "threadNeedsAnswer is true for a paused thread noted %s",
  (note) => {
    expect(threadNeedsAnswer(thread({ phase: "paused", note }))).toBe(true);
  },
);

test.each([
  "bots.thread.restored",
  "bots.thread.noProgress",
  "bots.thread.verifierRequired",
  "bots.thread.limit",
  "bots.thread.finished",
  "bots.thread.sourceError",
] as const)("threadNeedsAnswer is false for a paused thread noted %s", (note) => {
  expect(threadNeedsAnswer(thread({ phase: "paused", note }))).toBe(false);
});

test("threadNeedsAnswer is false for a paused thread with no note", () => {
  expect(threadNeedsAnswer(thread({ phase: "paused", note: null }))).toBe(false);
});

test.each(["running", "idle"] as const)(
  "threadNeedsAnswer is false for a %s thread, even noted waiting",
  (phase) => {
    expect(threadNeedsAnswer(thread({ phase, note: "bots.thread.waiting" }))).toBe(false);
  },
);

test("a paused thread noted waiting becomes a thread row naming the noteBot member", () => {
  const paused = thread({
    id: "th-1",
    title: "Ship the rail section",
    note: "bots.thread.waiting",
    noteBot: "m1",
    members: [member("m1", "Researcher")],
  });
  const result = needsYou(baseInput({ workspaceId: "ws-1", threads: [paused] }));
  expect(result.rows).toEqual([
    {
      kind: "thread",
      key: "thread:th-1",
      threadId: "th-1",
      title: "Ship the rail section",
      bot: "Researcher",
      note: "bots.thread.waiting",
    },
  ]);
  expect(result.rows.length).toBe(1);
});

test.each(["bots.thread.waiting", "bots.thread.noResult", "bots.thread.verifierFailed"] as const)(
  "a paused thread noted %s becomes a thread row",
  (note) => {
    const paused = thread({ note, noteBot: "m1" });
    const result = needsYou(baseInput({ workspaceId: "ws-1", threads: [paused] }));
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ kind: "thread", note });
  },
);

test.each([
  "bots.thread.noProgress",
  "bots.thread.verifierRequired",
  "bots.thread.limit",
  "bots.thread.finished",
  "bots.thread.sourceError",
] as const)("a paused thread noted %s is not a thread row", (note) => {
  const paused = thread({ note, noteBot: "m1" });
  const result = needsYou(baseInput({ workspaceId: "ws-1", threads: [paused] }));
  expect(result.rows).toEqual([]);
  expect(result.rows.length).toBe(0);
});

test.each(["idle", "running", "done"] as const)(
  "a %s thread noted waiting is not a thread row: only paused counts",
  (phase) => {
    const notPaused = thread({ phase, note: "bots.thread.waiting", noteBot: "m1" });
    const result = needsYou(baseInput({ workspaceId: "ws-1", threads: [notPaused] }));
    expect(result.rows).toEqual([]);
  },
);

test("a paused thread of another vault neither counts nor shows in Needs you; the active vault's still does", () => {
  const active = thread({ id: "th-active", workspaceId: "ws-1" });
  const other = thread({ id: "th-other", workspaceId: "ws-2" });
  const result = needsYou(baseInput({ workspaceId: "ws-1", threads: [active, other] }));
  expect(result.rows.map((row) => (row.kind === "thread" ? row.threadId : null))).toEqual([
    "th-active",
  ]);
  expect(result.rows.length).toBe(1);
});

test("bot is the noteBot member's name, read from the thread's own members", () => {
  const paused = thread({
    noteBot: "m2",
    members: [member("m1", "Researcher"), member("m2", "Writer")],
  });
  const result = needsYou(baseInput({ workspaceId: "ws-1", threads: [paused] }));
  expect(result.rows[0]).toMatchObject({ kind: "thread", bot: "Writer" });
});

test("bot is null when noteBot names no current member", () => {
  const paused = thread({ noteBot: "gone", members: [member("m1", "Researcher")] });
  const result = needsYou(baseInput({ workspaceId: "ws-1", threads: [paused] }));
  expect(result.rows[0]).toMatchObject({ kind: "thread", bot: null });
});

test("bot is null when noteBot is unset", () => {
  const paused = thread({ noteBot: null });
  const result = needsYou(baseInput({ workspaceId: "ws-1", threads: [paused] }));
  expect(result.rows[0]).toMatchObject({ kind: "thread", bot: null });
});

// --- proposals: attention filter ----------------------------------------------------------------

test("proposals with attention become rows; without attention they do not", () => {
  const shown = vaultProposal({ id: "p-shown", attention: true });
  const hidden = vaultProposal({ id: "p-hidden", attention: false });
  const result = needsYou(
    baseInput({ workspaceId: shown.origin.workspace_id, proposals: [shown, hidden] }),
  );
  expect(result.rows.map((row) => row.kind)).toEqual(["proposal"]);
  expect(result.rows.map((row) => (row.kind === "proposal" ? row.item.id : null))).toEqual([
    shown.id,
  ]);
});

test("a vault proposal of another vault neither counts nor shows in Needs you; the active vault's still does", () => {
  const active = vaultProposal({ id: "p-active" }); // default origin: ws-1
  const other = vaultProposal({
    id: "p-other",
    origin: { workspace_id: "ws-2", session_id: null },
  });
  const result = needsYou(baseInput({ workspaceId: "ws-1", proposals: [active, other] }));
  expect(result.rows.map((row) => (row.kind === "proposal" ? row.item.id : null))).toEqual([
    active.id,
  ]);
  expect(result.rows.length).toBe(1);
});

test("a skill item with attention becomes a proposal row, its path carried on the item", () => {
  const item = skillProposal();
  const result = needsYou(baseInput({ workspaceId: item.origin.workspace_id, proposals: [item] }));
  expect(result.rows).toEqual([
    { kind: "proposal", key: `proposal:skill_proposal:${item.id}`, item },
  ]);
  expect(result.rows.length).toBe(1);
});

test("a skill proposal of another vault neither counts nor shows in Needs you; the active vault's still does", () => {
  const active = skillProposal({ id: "sk-active" }); // default origin: ws-1
  const other = skillProposal({
    id: "sk-other",
    origin: { workspace_id: "ws-2", session_id: null },
  });
  const result = needsYou(baseInput({ workspaceId: "ws-1", proposals: [active, other] }));
  expect(result.rows.map((row) => (row.kind === "proposal" ? row.item.id : null))).toEqual([
    active.id,
  ]);
  expect(result.rows.length).toBe(1);
});

test("a question proposal item with attention becomes a proposal row", () => {
  const item = questionProposal();
  const result = needsYou(baseInput({ workspaceId: item.origin.workspace_id, proposals: [item] }));
  expect(result.rows).toEqual([
    { kind: "proposal", key: `proposal:question_proposal:${item.id}`, item },
  ]);
  expect(result.rows.length).toBe(1);
});

test("a question proposal of another vault neither counts nor shows in Needs you; the active vault's still does", () => {
  const active = questionProposal({ id: "qp-active" }); // default origin: ws-1
  const other = questionProposal({
    id: "qp-other",
    origin: { workspace_id: "ws-2", session_id: null },
  });
  const result = needsYou(baseInput({ workspaceId: "ws-1", proposals: [active, other] }));
  expect(result.rows.map((row) => (row.kind === "proposal" ? row.item.id : null))).toEqual([
    active.id,
  ]);
  expect(result.rows.length).toBe(1);
});

test("a change proposal item with attention becomes a proposal row", () => {
  const item = changeProposal();
  const result = needsYou(baseInput({ workspaceId: item.origin.workspace_id, proposals: [item] }));
  expect(result.rows).toEqual([
    { kind: "proposal", key: `proposal:change_proposal:${item.id}`, item },
  ]);
  expect(result.rows.length).toBe(1);
});

function actionProposal(overrides: Partial<ActionProposalItem> = {}): ActionProposalItem {
  return {
    kind: "action_proposal",
    id: "11111111-1111-4111-8111-111111111111",
    origin: { workspace_id: "ws-1", session_id: null },
    revision: RETRO_HASH,
    state: "open",
    attention: true,
    title: "Save: open the weekly line",
    record: {
      title: "Open the weekly line",
      when: "Every Monday",
      what: "Opens the weekly line",
      why: "You accepted this kind of idea twice",
      buttons: [{ type: "open_line", label: "Open line", text: null }],
      cap: "badge",
      cooldown: "At most once a day",
      shadow: "Runs silently for a week",
      by_itself: null,
    },
    accepts: [
      { day: "2026-12-01", count: 2 },
      { day: "2026-12-03", count: 1 },
    ],
    created_at: "2026-12-04T03:04:05.678Z",
    updated_at: "2026-12-04T03:04:05.678Z",
    approved_at: null,
    rejected_at: null,
    ...overrides,
  };
}

test("an open action offer needs the owner like an open change proposal; a closed one does not", () => {
  const shown = actionProposal();
  const hidden = actionProposal({
    id: "22222222-2222-4222-8222-222222222222",
    state: "approved",
    attention: false,
  });
  const result = needsYou(baseInput({ workspaceId: "ws-1", proposals: [shown, hidden] }));
  expect(result.rows).toEqual([
    { kind: "proposal", key: `proposal:action_proposal:${shown.id}`, item: shown },
  ]);
  expect(result.rows.length).toBe(1);
});

test("an action offer of another vault neither counts nor shows in Needs you", () => {
  const other = actionProposal({ origin: { workspace_id: "ws-2", session_id: null } });
  const result = needsYou(baseInput({ workspaceId: "ws-1", proposals: [other] }));
  expect(result.rows.length).toBe(0);
});

test("a change proposal of another vault neither counts nor shows in Needs you; the active vault's still does", () => {
  const active = changeProposal({ id: "ch-active" }); // default origin: ws-1
  const other = changeProposal({
    id: "ch-other",
    origin: { workspace_id: "ws-2", session_id: null },
  });
  const result = needsYou(baseInput({ workspaceId: "ws-1", proposals: [active, other] }));
  expect(result.rows.map((row) => (row.kind === "proposal" ? row.item.id : null))).toEqual([
    active.id,
  ]);
  expect(result.rows.length).toBe(1);
});

test("an open change item counts in Needs you the same as other open proposals; a closed one does not", () => {
  const shown = changeProposal({ id: "ch-shown", state: "open", attention: true });
  const hidden = changeProposal({ id: "ch-hidden", state: "approved", attention: false });
  const result = needsYou(
    baseInput({ workspaceId: shown.origin.workspace_id, proposals: [shown, hidden] }),
  );
  expect(result.rows.map((row) => (row.kind === "proposal" ? row.item.id : null))).toEqual([
    shown.id,
  ]);
  expect(result.rows.length).toBe(1);
});

// --- order, keys and count ----------------------------------------------------------------------

test("rows are ordered threads, then proposals, both counted together", () => {
  const proposal = vaultProposal({ attention: true });
  const result = needsYou(
    baseInput({ workspaceId: "ws-1", threads: [thread({ id: "th-1" })], proposals: [proposal] }),
  );
  expect(result.rows.map((row) => row.key)).toEqual([
    "thread:th-1",
    `proposal:vault_proposal:${proposal.id}`,
  ]);
});
