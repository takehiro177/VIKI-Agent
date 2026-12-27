/**
 * createApprovalExecutor's branches — vault approve/reject, skill approve/reject,
 * question-proposal approve/reject (relabelled Undo once in use), change-proposal approve/reject
 * (relabelled Draft again once approved) — the other-vault and
 * not-supported guards — plus call order, refused and unanswered sends and the changed contract.
 */
import { expect, test, vi } from "vitest";
import {
  type ChangeActResult,
  type DecisionLoopApi,
  DecisionLoopApiError,
} from "../../clients/decisionLoop/types";
import {
  type ActionProposalItem,
  type ChangeProposalItem,
  type DecisionsApi,
  DecisionsApiError,
  type ProposalDetail,
  type QuestionProposalItem,
  type VaultProposalItem,
} from "../../state/decisionsApi";
import {
  type SkillProposalDetail,
  type SkillProposalItem,
  type SkillProposalsApi,
  SkillProposalsApiError,
} from "../../state/skillProposalsApi";
import { ApprovalActionError, createApprovalExecutor } from "./approvalExecutor";
import { proposalHandoffText, proposalRejectText } from "./handoff";
import { applyHandoffText } from "./skillHandoff";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

function notUsed(): never {
  throw new Error("not used in this test");
}

function vaultRow(over: Partial<VaultProposalItem> = {}): VaultProposalItem {
  return {
    kind: "vault_proposal",
    id: "p-1",
    origin: { workspace_id: "ws-1", session_id: null },
    revision: HASH_A,
    state: "open",
    attention: true,
    title: "a.md",
    ref: "a.md",
    origin_kind: "note_edit",
    base_revision: HASH_A,
    text_bytes: 5,
    handed_at: null,
    created_at: "2026-10-02T03:04:05.678Z",
    ...over,
  };
}

function detailFor(row: VaultProposalItem, over: Partial<ProposalDetail> = {}): ProposalDetail {
  return {
    ...row,
    current_revision: row.base_revision,
    proposed_text: "new text",
    diff: "--- a/a.md\n+++ b/a.md\n-old\n+new",
    diff_reason: null,
    ...over,
  };
}

function skillRow(over: Partial<SkillProposalItem> = {}): SkillProposalItem {
  return {
    kind: "skill_proposal",
    id: "sk-1",
    origin: { workspace_id: "ws-1", session_id: null },
    revision: HASH_A,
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
    ...over,
  };
}

function questionRow(over: Partial<QuestionProposalItem> = {}): QuestionProposalItem {
  return {
    kind: "question_proposal",
    // isQuestionProposalItem (the executor's own guard) requires a canonical UUID, unlike the
    // vault/skill rows above.
    id: "22222222-2222-4222-8222-222222222222",
    origin: { workspace_id: "ws-1", session_id: null },
    revision: HASH_A,
    state: "open",
    attention: true,
    title: "Question change: Worth a note?",
    name: "worth_note",
    created_at: "2026-10-02T03:04:05.678Z",
    updated_at: "2026-10-02T03:04:05.678Z",
    approved_at: null,
    rejected_at: null,
    reason: null,
    ...over,
  };
}

function changeRow(over: Partial<ChangeProposalItem> = {}): ChangeProposalItem {
  return {
    kind: "change_proposal",
    id: "33333333-3333-4333-8333-333333333333",
    origin: { workspace_id: "ws-1", session_id: null },
    revision: HASH_A,
    state: "open",
    attention: true,
    title: "Link proposal: a.md to b.md",
    change: "note_link",
    ref: "a.md",
    created_at: "2026-10-02T03:04:05.678Z",
    updated_at: "2026-10-02T03:04:05.678Z",
    approved_at: null,
    rejected_at: null,
    reason: null,
    ...over,
  };
}

function skillDetailFor(
  row: SkillProposalItem,
  over: Partial<SkillProposalDetail> = {},
): SkillProposalDetail {
  return {
    ...row,
    text: "SKILL.md body",
    current_text: null,
    diff: "",
    diff_reason: "no_source",
    description: "does a thing",
    unsupported_fields: [],
    shadowed: false,
    policy: "ordinary",
    ...over,
  };
}

/** A fake `DecisionsApi` plus the three injected callbacks, all pushing a tag to one shared
 * `order` array so a test can assert both which calls happened and in what sequence. */
function harness(
  config: {
    activeWorkspaceId?: string | null;
    detail?: ProposalDetail;
    openDraftResult?: boolean;
    proposalActError?: Error;
    skillDetail?: SkillProposalDetail;
    skillActError?: unknown;
    noSkills?: boolean;
    questionActError?: unknown;
    noQuestions?: boolean;
    changeActError?: unknown;
    changeDraft?: string;
  } = {},
) {
  const order: string[] = [];
  const api: DecisionsApi = {
    decisions: notUsed,
    async proposalDetail() {
      order.push("proposalDetail");
      return config.detail ?? detailFor(vaultRow());
    },
    async proposalAct(_id, action) {
      order.push(`proposalAct:${action}`);
      if (config.proposalActError) throw config.proposalActError;
      return null;
    },
    createProposal: notUsed,
  };
  const skillDetail = vi.fn(async () => {
    order.push("skillDetail");
    return config.skillDetail ?? skillDetailFor(skillRow());
  });
  const skillAct = vi.fn(async () => {
    order.push("skillAct");
    if (config.skillActError) throw config.skillActError;
    return null;
  });
  const skills: SkillProposalsApi = {
    create: notUsed,
    detail: skillDetail,
    act: skillAct,
  } as unknown as SkillProposalsApi;
  const actProposal = vi.fn(
    async (
      _id: string,
      _action: "approve" | "reject",
      _revision: string,
      _reason?: string,
    ): Promise<QuestionProposalItem> => {
      order.push("actProposal");
      if (config.questionActError) throw config.questionActError;
      return questionRow();
    },
  );
  const actChange = vi.fn(
    async (
      _id: string,
      action2: "approve" | "reject",
      _revision: string,
      _reason?: string,
    ): Promise<ChangeActResult> => {
      order.push("actChange");
      if (config.changeActError) throw config.changeActError;
      return {
        change: changeRow(),
        draft: action2 === "reject" ? null : (config.changeDraft ?? "draft text"),
      };
    },
  );
  const questions: Pick<DecisionLoopApi, "actProposal" | "actChange"> = {
    actProposal,
    actChange,
  };
  const openDraft = vi.fn((_text: string): boolean => {
    order.push("openDraft");
    return config.openDraftResult ?? true;
  });
  const changed = vi.fn((): void => {
    order.push("changed");
  });
  const run = createApprovalExecutor({
    api,
    ...(config.noSkills ? {} : { skills }),
    ...(config.noQuestions ? {} : { questions }),
    activeWorkspaceId: config.activeWorkspaceId ?? "ws-1",
    openDraft,
    changed,
  });
  return {
    order,
    openDraft,
    changed,
    run,
    skillDetail,
    skillAct,
    actProposal,
    actChange,
  };
}

test("vault approve reads the detail, records the hand-off, then opens the draft", async () => {
  const row = vaultRow();
  const detail = detailFor(row);
  const h = harness({ detail });
  await h.run(row, "approve", "");
  expect(h.order).toEqual(["proposalDetail", "proposalAct:handoff", "openDraft", "changed"]);
  expect(h.openDraft).toHaveBeenCalledWith(proposalHandoffText(detail));
});

test.each([
  ["stale", "The note changed after this was proposed"],
  ["applied", "The note already holds this change."],
  ["source_missing", "The original note can't be found."],
  ["unknown", "VIKI Agent couldn't do this just now."],
] as const)("vault approve of a %s proposal says why, without acting", async (state, words) => {
  const row = vaultRow();
  const h = harness({ detail: detailFor(row, { state }) });
  await expect(h.run(row, "approve", "")).rejects.toMatchObject({
    ownerText: expect.stringContaining(words),
  });
  expect(h.order).toEqual(["proposalDetail", "changed"]);
});

test.each([
  ["stale_proposal", "The note changed after this was proposed"],
  ["already_applied", "The note already holds this change."],
  ["unknown_proposal", "already answered or withdrawn"],
])("a hand-off refused as %s says so", async (code, words) => {
  const h = harness({ proposalActError: new DecisionsApiError(code) });
  await expect(h.run(vaultRow(), "approve", "")).rejects.toMatchObject({
    ownerText: expect.stringContaining(words),
  });
  expect(h.openDraft).not.toHaveBeenCalled();
});

test.each([
  ["not_applicable", "changed or was already answered"],
  ["unknown_item", "This proposal is gone."],
])("a change refused as %s says so", async (code, words) => {
  const h = harness({ changeActError: new DecisionLoopApiError(code, 409) });
  await expect(h.run(changeRow(), "approve", "")).rejects.toMatchObject({
    ownerText: expect.stringContaining(words),
  });
});

test("vault approve throws editor_full after the hand-off is recorded when the draft has no room", async () => {
  const row = vaultRow();
  const detail = detailFor(row);
  const h = harness({ detail, openDraftResult: false });
  await expect(h.run(row, "approve", "")).rejects.toMatchObject({
    code: "editor_full",
    ownerText:
      "The hand-off was recorded, but this window has no room for another draft. Close a draft, then use Create a draft in the proposal.",
  } satisfies Partial<ApprovalActionError>);
  expect(h.order).toEqual(["proposalDetail", "proposalAct:handoff", "openDraft", "changed"]);
});

const UNANSWERED =
  "VIKI Agent did not hear back, so it can't tell whether this was recorded. The list shows what was recorded.";

test("a vault hand-off with no answer says so and opens no draft", async () => {
  const row = vaultRow();
  const detail = detailFor(row);
  const h = harness({ detail, proposalActError: new Error("network down") });
  await expect(h.run(row, "approve", "")).rejects.toMatchObject({ ownerText: UNANSWERED });
  expect(h.order).toEqual(["proposalDetail", "proposalAct:handoff", "changed"]);
  expect(h.openDraft).not.toHaveBeenCalled();
});

test("vault reject withdraws, then opens the reject draft", async () => {
  const row = vaultRow();
  const h = harness();
  await h.run(row, "reject", "stale info");
  expect(h.order).toEqual(["proposalAct:withdraw", "openDraft", "changed"]);
  expect(h.openDraft).toHaveBeenCalledWith(proposalRejectText(row, "stale info"));
});

/** A withdraw whose answer is lost, then the proposal as the read after it finds it. */
function lostWithdraw(read: () => Promise<ProposalDetail>) {
  const openDraft = vi.fn((_text: string) => true);
  const run = createApprovalExecutor({
    api: {
      proposalAct: async () => {
        throw new DOMException("aborted", "AbortError");
      },
      proposalDetail: read,
    } as unknown as DecisionsApi,
    activeWorkspaceId: "ws-1",
    openDraft,
    changed: () => {},
  });
  return { run, openDraft };
}

test("a reject whose answer was lost opens the draft once the proposal is gone", async () => {
  const row = vaultRow();
  const h = lostWithdraw(async () => {
    throw new DecisionsApiError("unknown_proposal");
  });
  await h.run(row, "reject", "a duplicate");
  expect(h.openDraft).toHaveBeenCalledWith(proposalRejectText(row, "a duplicate"));
});

test.each([
  ["still there", async () => detailFor(vaultRow()), "The proposal is still waiting. Try again."],
  [
    "unreadable",
    async (): Promise<ProposalDetail> => {
      throw new TypeError("Failed to fetch");
    },
    UNANSWERED,
  ],
])("a lost reject whose proposal is %s opens no draft", async (_name, read, words) => {
  const h = lostWithdraw(read);
  await expect(h.run(vaultRow(), "reject", "a duplicate")).rejects.toMatchObject({
    ownerText: words,
  });
  expect(h.openDraft).not.toHaveBeenCalled();
});

test("vault reject throws editor_full after the withdrawal when the draft has no room", async () => {
  const row = vaultRow();
  const h = harness({ openDraftResult: false });
  await expect(h.run(row, "reject", "")).rejects.toMatchObject({
    code: "editor_full",
    ownerText: "The proposal was withdrawn, but this window has no room for the draft to VIKI.",
  } satisfies Partial<ApprovalActionError>);
  expect(h.order).toEqual(["proposalAct:withdraw", "openDraft", "changed"]);
});

test("vault actions throw other_vault before any call when the proposal is for another vault", async () => {
  const row = vaultRow({ origin: { workspace_id: "ws-2", session_id: null } });
  for (const action of ["approve", "edit", "reject"] as const) {
    const h = harness({ activeWorkspaceId: "ws-1" });
    await expect(h.run(row, action, "")).rejects.toMatchObject({
      code: "other_vault",
    } satisfies Partial<ApprovalActionError>);
    expect(h.order).toEqual(["changed"]);
  }
});

test("vault edit throws not_supported without any call", async () => {
  const h = harness();
  await expect(h.run(vaultRow(), "edit", "")).rejects.toMatchObject({
    code: "not_supported",
  } satisfies Partial<ApprovalActionError>);
  expect(h.order).toEqual(["changed"]);
});

test("skill approve reads the detail, then acts with the detail's revision, then opens the draft", async () => {
  const row = skillRow();
  const detail = skillDetailFor(row);
  const h = harness({ skillDetail: detail });
  await h.run(row, "approve", "");
  expect(h.order).toEqual(["skillDetail", "skillAct", "openDraft", "changed"]);
  expect(h.skillAct).toHaveBeenCalledWith(row.id, "approve", detail.revision);
  expect(h.openDraft).toHaveBeenCalledWith(applyHandoffText(detail), "claude");
});

test("skill approve throws changed when the fetched detail's revision differs, without acting", async () => {
  const row = skillRow({ revision: HASH_A });
  const detail = skillDetailFor(row, { revision: HASH_B });
  const h = harness({ skillDetail: detail });
  await expect(h.run(row, "approve", "")).rejects.toMatchObject({
    code: "changed",
  } satisfies Partial<ApprovalActionError>);
  expect(h.order).toEqual(["skillDetail", "changed"]);
  expect(h.skillAct).not.toHaveBeenCalled();
});

test("skill approve throws editor_full after the act is recorded when the draft has no room", async () => {
  const row = skillRow();
  const detail = skillDetailFor(row);
  const h = harness({ skillDetail: detail, openDraftResult: false });
  await expect(h.run(row, "approve", "")).rejects.toMatchObject({
    code: "editor_full",
    ownerText:
      "The approval was recorded, but this window has no room for another draft. Close a draft, then use Approve in the proposal to make the draft again.",
  } satisfies Partial<ApprovalActionError>);
  expect(h.order).toEqual(["skillDetail", "skillAct", "openDraft", "changed"]);
});

test("a refused skill approve surfaces skillRefusal's line instead of the raw server error", async () => {
  const row = skillRow();
  const detail = skillDetailFor(row);
  const h = harness({
    skillDetail: detail,
    skillActError: new SkillProposalsApiError("stale_revision"),
  });
  await expect(h.run(row, "approve", "")).rejects.toMatchObject({
    code: "refused",
    ownerText: "This proposal changed since you opened it. Open it again.",
  } satisfies Partial<ApprovalActionError>);
  expect(h.order).toEqual(["skillDetail", "skillAct", "changed"]);
  expect(h.openDraft).not.toHaveBeenCalled();
});

test("skill reject with a note calls act with the note and opens no draft", async () => {
  const row = skillRow();
  const h = harness();
  await h.run(row, "reject", "too vague");
  expect(h.skillAct).toHaveBeenCalledWith(row.id, "reject", row.revision, undefined, "too vague");
  expect(h.openDraft).not.toHaveBeenCalled();
  expect(h.order).toEqual(["skillAct", "changed"]);
});

test("skill reject without a note calls act with no reason, and opens no draft", async () => {
  const row = skillRow();
  const h = harness();
  await h.run(row, "reject", "");
  expect(h.skillAct).toHaveBeenCalledWith(row.id, "reject", row.revision, undefined, undefined);
  expect(h.openDraft).not.toHaveBeenCalled();
});

test("a refused skill reject surfaces skillRefusal's line instead of the raw server error", async () => {
  const row = skillRow();
  const h = harness({ skillActError: new SkillProposalsApiError("already_applied") });
  await expect(h.run(row, "reject", "")).rejects.toMatchObject({
    code: "refused",
    ownerText: "The skill file already matches this proposal.",
  } satisfies Partial<ApprovalActionError>);
});

test("skill actions throw other_vault before any call when the proposal is for another vault", async () => {
  const row = skillRow({ origin: { workspace_id: "ws-2", session_id: null } });
  for (const action of ["approve", "reject"] as const) {
    const h = harness({ activeWorkspaceId: "ws-1" });
    await expect(h.run(row, action, "")).rejects.toMatchObject({
      code: "other_vault",
    } satisfies Partial<ApprovalActionError>);
    expect(h.order).toEqual(["changed"]);
  }
});

test("skill edit throws not_supported without any call", async () => {
  const h = harness();
  await expect(h.run(skillRow(), "edit", "")).rejects.toMatchObject({
    code: "not_supported",
  } satisfies Partial<ApprovalActionError>);
  expect(h.order).toEqual(["changed"]);
});

test("no skills api gives not_supported for a skill row, before any call", async () => {
  const row = skillRow();
  const h = harness({ noSkills: true });
  await expect(h.run(row, "approve", "")).rejects.toMatchObject({
    code: "not_supported",
  } satisfies Partial<ApprovalActionError>);
  expect(h.order).toEqual(["changed"]);
});

test("question approve calls actProposal with the row's revision, opens no draft", async () => {
  const row = questionRow({ state: "open", revision: HASH_A });
  const h = harness();
  await h.run(row, "approve", "");
  expect(h.order).toEqual(["actProposal", "changed"]);
  expect(h.actProposal).toHaveBeenCalledWith(row.id, "approve", HASH_A, undefined);
  expect(h.openDraft).not.toHaveBeenCalled();
});

test("a question approve with no answer says so and opens no draft", async () => {
  const row = questionRow();
  const boom = new Error("network down");
  const h = harness({ questionActError: boom });
  await expect(h.run(row, "approve", "")).rejects.toMatchObject({ ownerText: UNANSWERED });
  expect(h.order).toEqual(["actProposal", "changed"]);
  expect(h.openDraft).not.toHaveBeenCalled();
});

test("question reject with a note calls actProposal with the note, opens no draft", async () => {
  const row = questionRow({ state: "open" });
  const h = harness();
  await h.run(row, "reject", "too soon");
  expect(h.actProposal).toHaveBeenCalledWith(row.id, "reject", row.revision, "too soon");
  expect(h.openDraft).not.toHaveBeenCalled();
  expect(h.order).toEqual(["actProposal", "changed"]);
});

test("question reject (undoing an approved wording) without a note passes no reason", async () => {
  const row = questionRow({ state: "approved" });
  const h = harness();
  await h.run(row, "reject", "");
  expect(h.actProposal).toHaveBeenCalledWith(row.id, "reject", row.revision, undefined);
  expect(h.openDraft).not.toHaveBeenCalled();
});

test("a question reject with no answer says so and opens no draft", async () => {
  const row = questionRow({ state: "approved" });
  const boom = new Error("stale revision");
  const h = harness({ questionActError: boom });
  await expect(h.run(row, "reject", "")).rejects.toMatchObject({ ownerText: UNANSWERED });
  expect(h.order).toEqual(["actProposal", "changed"]);
  expect(h.openDraft).not.toHaveBeenCalled();
});

test("question actions throw other_vault before any call when the proposal is for another vault", async () => {
  const row = questionRow({ origin: { workspace_id: "ws-2", session_id: null } });
  for (const action of ["approve", "reject", "edit"] as const) {
    const h = harness({ activeWorkspaceId: "ws-1" });
    await expect(h.run(row, action, "")).rejects.toMatchObject({
      code: "other_vault",
    } satisfies Partial<ApprovalActionError>);
    expect(h.order).toEqual(["changed"]);
  }
});

test("question edit throws not_supported without any call", async () => {
  const h = harness();
  await expect(h.run(questionRow(), "edit", "")).rejects.toMatchObject({
    code: "not_supported",
  } satisfies Partial<ApprovalActionError>);
  expect(h.order).toEqual(["changed"]);
});

test("no questions api gives not_supported for a question row, before any call", async () => {
  const row = questionRow();
  const h = harness({ noQuestions: true });
  await expect(h.run(row, "approve", "")).rejects.toMatchObject({
    code: "not_supported",
  } satisfies Partial<ApprovalActionError>);
  expect(h.order).toEqual(["changed"]);
});

test("approve opens the change draft", async () => {
  const row = changeRow({ state: "open", revision: HASH_A });
  const draft =
    "Link two notes in this vault by adding one wikilink line to the first note, as described below:\n- ...";
  const h = harness({ changeDraft: draft });
  await h.run(row, "approve", "");
  expect(h.order).toEqual(["actChange", "openDraft", "changed"]);
  expect(h.actChange).toHaveBeenCalledWith(row.id, "approve", HASH_A, undefined);
  expect(h.openDraft).toHaveBeenCalledWith(draft);
});

test("change approve on an approved row still acts (Draft again) and opens the redrawn draft", async () => {
  const row = changeRow({ state: "approved" });
  const h = harness({ changeDraft: "same draft, again" });
  await h.run(row, "approve", "");
  expect(h.actChange).toHaveBeenCalledWith(row.id, "approve", row.revision, undefined);
  expect(h.openDraft).toHaveBeenCalledWith("same draft, again");
});

test("change approve throws editor_full after the act is recorded when the draft has no room", async () => {
  const row = changeRow();
  const h = harness({ openDraftResult: false });
  await expect(h.run(row, "approve", "")).rejects.toMatchObject({
    code: "editor_full",
    ownerText:
      "The approval was recorded, but this window has no room for another draft. Close a draft, then use Draft again in Approvals.",
  } satisfies Partial<ApprovalActionError>);
  expect(h.order).toEqual(["actChange", "openDraft", "changed"]);
});

test("a change approve with no answer says so and opens no draft", async () => {
  const row = changeRow();
  const boom = new Error("network down");
  const h = harness({ changeActError: boom });
  await expect(h.run(row, "approve", "")).rejects.toMatchObject({ ownerText: UNANSWERED });
  expect(h.order).toEqual(["actChange", "changed"]);
  expect(h.openDraft).not.toHaveBeenCalled();
});

test("change reject with a reason calls actChange with it, opens no draft", async () => {
  const row = changeRow({ state: "open" });
  const h = harness();
  await h.run(row, "reject", "too soon");
  expect(h.actChange).toHaveBeenCalledWith(row.id, "reject", row.revision, "too soon");
  expect(h.openDraft).not.toHaveBeenCalled();
  expect(h.order).toEqual(["actChange", "changed"]);
});

test("change reject without a reason passes none, and opens no draft", async () => {
  const row = changeRow({ state: "open" });
  const h = harness();
  await h.run(row, "reject", "");
  expect(h.actChange).toHaveBeenCalledWith(row.id, "reject", row.revision, undefined);
  expect(h.openDraft).not.toHaveBeenCalled();
});

test("a change reject with no answer says so and opens no draft", async () => {
  const row = changeRow({ state: "open" });
  const boom = new Error("stale revision");
  const h = harness({ changeActError: boom });
  await expect(h.run(row, "reject", "")).rejects.toMatchObject({ ownerText: UNANSWERED });
  expect(h.order).toEqual(["actChange", "changed"]);
  expect(h.openDraft).not.toHaveBeenCalled();
});

test("change actions throw other_vault before any call when the proposal is for another vault", async () => {
  const row = changeRow({ origin: { workspace_id: "ws-2", session_id: null } });
  for (const action of ["approve", "reject", "edit"] as const) {
    const h = harness({ activeWorkspaceId: "ws-1" });
    await expect(h.run(row, action, "")).rejects.toMatchObject({
      code: "other_vault",
    } satisfies Partial<ApprovalActionError>);
    expect(h.order).toEqual(["changed"]);
  }
});

test("change edit throws not_supported without any call", async () => {
  const h = harness();
  await expect(h.run(changeRow(), "edit", "")).rejects.toMatchObject({
    code: "not_supported",
  } satisfies Partial<ApprovalActionError>);
  expect(h.order).toEqual(["changed"]);
});

test("no questions api gives not_supported for a change row, before any call", async () => {
  const row = changeRow();
  const h = harness({ noQuestions: true });
  await expect(h.run(row, "approve", "")).rejects.toMatchObject({
    code: "not_supported",
  } satisfies Partial<ApprovalActionError>);
  expect(h.order).toEqual(["changed"]);
});

test("ApprovalActionError carries its code and owner text", () => {
  const error = new ApprovalActionError("other_vault", "This proposal is for another vault.");
  expect(error).toBeInstanceOf(Error);
  expect(error.code).toBe("other_vault");
  expect(error.ownerText).toBe("This proposal is for another vault.");
});

function actionRow(over: Partial<ActionProposalItem> = {}): ActionProposalItem {
  return {
    kind: "action_proposal",
    id: "44444444-4444-4444-8444-444444444444",
    origin: { workspace_id: "ws-1", session_id: null },
    revision: HASH_A,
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
    ...over,
  };
}

test.each(["approve", "reject"] as const)(
  "action %s calls actProposal on the row's revision with no reason, opens no draft",
  async (action) => {
    const row = actionRow();
    const h = harness();
    await h.run(row, action, "a typed note");
    expect(h.actProposal).toHaveBeenCalledWith(row.id, action, row.revision, undefined);
    expect(h.actChange).not.toHaveBeenCalled();
    expect(h.openDraft).not.toHaveBeenCalled();
    expect(h.order).toEqual(["actProposal", "changed"]);
  },
);

test("action edit is not supported, with no call", async () => {
  const h = harness();
  await expect(h.run(actionRow(), "edit", "")).rejects.toMatchObject({ code: "not_supported" });
  expect(h.actProposal).not.toHaveBeenCalled();
});

test("an action offer of another vault throws other_vault before any call", async () => {
  const h = harness();
  const row = actionRow({ origin: { workspace_id: "ws-2", session_id: null } });
  await expect(h.run(row, "approve", "")).rejects.toMatchObject({ code: "other_vault" });
  expect(h.actProposal).not.toHaveBeenCalled();
});

test("an action offer without the questions api throws not_supported", async () => {
  const h = harness({ noQuestions: true });
  await expect(h.run(actionRow(), "approve", "")).rejects.toMatchObject({
    code: "not_supported",
  });
});
