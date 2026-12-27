/**
 * Runs one approval action against the server: a vault proposal's hand-off or withdraw, a skill
 * proposal's approve or reject, a question proposal's approve, reject or undo, or a change
 * proposal's approve or reject. The vault's hand-off and withdraw, the skill's approve, and the
 * change's approve (open or, relabelled Draft again, approved) each open their own draft for the
 * user to send after; the skill's reject and every question- or change-proposal reject open
 * none. A pure factory — no React.
 */
import { type DecisionLoopApi, DecisionLoopApiError } from "../../clients/decisionLoop/types";
import type { ChatAgent } from "../../state/chatAgents";
import {
  type DecisionsApi,
  DecisionsApiError,
  isActionProposalItem,
  isChangeProposalItem,
  isQuestionProposalItem,
} from "../../state/decisionsApi";
import type { ProposalNeed } from "../../state/needsYou";
import {
  type SkillProposalsApi,
  SkillProposalsApiError,
  skillRefusal,
} from "../../state/skillProposalsApi";
import type { ApprovalAction } from "./approvalKinds";
import { proposalHandoffText, proposalRejectText } from "./handoff";
import { skillApplyDraft } from "./skillHandoff";

/** Thrown when an approval action cannot proceed; `ownerText` is shown to the user verbatim. */
export class ApprovalActionError extends Error {
  constructor(
    readonly code: "changed" | "editor_full" | "other_vault" | "not_supported" | "refused",
    readonly ownerText: string,
  ) {
    super(code);
  }
}

export const UNANSWERED =
  "VIKI Agent did not hear back, so it can't tell whether this was recorded. The list shows what was recorded.";

// The server's refusals a retry may not change, each with what to do next.
const REFUSALS: Readonly<Record<string, string>> = {
  stale_proposal:
    "The note changed after this was proposed, so it can't be used. Ask VIKI for a new proposal.",
  already_applied: "The note already holds this change. There is nothing more to do.",
  source_missing: "The original note can't be found. Ask VIKI for a new proposal.",
  unknown_proposal: "This proposal was already answered or withdrawn. There is nothing more to do.",
  unavailable: "VIKI Agent couldn't do this just now. Try again.",
  not_applicable:
    "This proposal changed or was already answered. If you still want the change, ask VIKI for a new proposal.",
  unknown_item: "This proposal is gone. There is nothing more to do.",
};

// The states a note proposal cannot be handed off from, as the server's refusal names them.
const UNUSABLE: Readonly<Record<string, string>> = {
  stale: "stale_proposal",
  applied: "already_applied",
  source_missing: "source_missing",
  unknown: "unavailable",
};

/** The server's code, or null when no answer was heard: a time-out, a lost connection or an
 * unreadable reply. */
function serverCode(error: unknown): string | null {
  const heard =
    error instanceof DecisionsApiError ||
    error instanceof SkillProposalsApiError ||
    (error instanceof DecisionLoopApiError && error.status !== 0);
  return heard && error.code !== "invalid_response" ? error.code : null;
}

/** True when a send's answer was never heard, so the server may have recorded it. */
export const unanswered = (error: unknown): boolean => serverCode(error) === null;

/** The line for a send that failed, or null where there is none; the inspector uses it too. */
export function sendRefusal(error: unknown): string | null {
  const code = serverCode(error);
  return code === null ? UNANSWERED : (REFUSALS[code] ?? null);
}

/** `code`'s line, or `error` itself where there is none. */
function refusal(code: string, error?: unknown): unknown {
  const words = REFUSALS[code];
  return words ? new ApprovalActionError("refused", words) : error;
}

/** A send that records something. A refusal is named; a lost answer is not "nothing was
 * recorded". */
async function sent<T>(send: Promise<T>): Promise<T> {
  try {
    return await send;
  } catch (error) {
    const words = sendRefusal(error);
    throw words === null ? error : new ApprovalActionError("refused", words);
  }
}

export function createApprovalExecutor(d: {
  api: DecisionsApi;
  skills?: SkillProposalsApi;
  questions?: Pick<DecisionLoopApi, "actProposal" | "actChange">;
  activeWorkspaceId: string | null;
  openDraft(text: string, agent?: ChatAgent): boolean;
  changed(): void;
}): (row: ProposalNeed, action: ApprovalAction, note: string) => Promise<void> {
  return async (row, action, note) => {
    try {
      if (row.origin.workspace_id !== d.activeWorkspaceId) {
        throw new ApprovalActionError("other_vault", "This proposal is for another vault.");
      }
      if (row.kind === "skill_proposal") {
        if (!d.skills) {
          throw new ApprovalActionError("not_supported", "This action isn't available from here.");
        }
        const skills = d.skills;
        if (action === "approve") {
          const detail = await skills.detail(row.id).catch((error: unknown) => {
            throw serverCode(error) === null
              ? error
              : new ApprovalActionError("refused", skillRefusal(error));
          });
          if (detail.revision !== row.revision) {
            throw new ApprovalActionError(
              "changed",
              "This proposal changed since you opened it. Review it again before approving.",
            );
          }
          try {
            await skills.act(row.id, "approve", detail.revision);
          } catch (error) {
            throw new ApprovalActionError(
              "refused",
              serverCode(error) === null ? UNANSWERED : skillRefusal(error),
            );
          }
          if (!d.openDraft(...skillApplyDraft(detail))) {
            throw new ApprovalActionError(
              "editor_full",
              "The approval was recorded, but this window has no room for another draft. Close a draft, then use Approve in the proposal to make the draft again.",
            );
          }
        } else if (action === "reject") {
          try {
            await skills.act(row.id, "reject", row.revision, undefined, note || undefined);
          } catch (error) {
            throw new ApprovalActionError(
              "refused",
              serverCode(error) === null ? UNANSWERED : skillRefusal(error),
            );
          }
        } else {
          throw new ApprovalActionError("not_supported", "This action isn't available from here.");
        }
        return;
      }
      if (isQuestionProposalItem(row)) {
        if (!d.questions) {
          throw new ApprovalActionError("not_supported", "This action isn't available from here.");
        }
        if (action !== "approve" && action !== "reject") {
          throw new ApprovalActionError("not_supported", "This action isn't available from here.");
        }
        // Approve and reject (shown as Undo once the wording is in use) both apply right away,
        // server-side compare-and-set on the row's own revision: no draft either way.
        await sent(d.questions.actProposal(row.id, action, row.revision, note || undefined));
        return;
      }
      if (isActionProposalItem(row)) {
        if (!d.questions || (action !== "approve" && action !== "reject")) {
          throw new ApprovalActionError("not_supported", "This action isn't available from here.");
        }
        // An offer refuses a reason (codes only), so none is sent; no draft.
        await sent(d.questions.actProposal(row.id, action, row.revision, undefined));
        return;
      }
      if (isChangeProposalItem(row)) {
        if (!d.questions) {
          throw new ApprovalActionError("not_supported", "This action isn't available from here.");
        }
        if (action !== "approve" && action !== "reject") {
          throw new ApprovalActionError("not_supported", "This action isn't available from here.");
        }
        // Compare-and-set on the row's own revision, as a question proposal's act is. Reject
        // answers no draft; approve answers one both while open and, relabelled Draft again,
        // once approved (the server writes nothing the second time, only answers it again).
        const result = await sent(
          d.questions.actChange(row.id, action, row.revision, note || undefined),
        );
        if (action === "reject") return;
        if (result.draft === null || !d.openDraft(result.draft)) {
          throw new ApprovalActionError(
            "editor_full",
            "The approval was recorded, but this window has no room for another draft. Close a draft, then use Draft again in Approvals.",
          );
        }
        return;
      }
      if (action === "approve") {
        const detail = await d.api.proposalDetail(row.id).catch((error: unknown) => {
          const code = serverCode(error);
          throw code === null ? error : refusal(code, error);
        });
        const unusable = UNUSABLE[detail.state];
        if (unusable) throw refusal(unusable);
        await sent(d.api.proposalAct(row.id, "handoff"));
        if (!d.openDraft(proposalHandoffText(detail))) {
          throw new ApprovalActionError(
            "editor_full",
            "The hand-off was recorded, but this window has no room for another draft. Close a draft, then use Create a draft in the proposal.",
          );
        }
      } else if (action === "reject") {
        try {
          await d.api.proposalAct(row.id, "withdraw");
        } catch (error) {
          const code = serverCode(error);
          if (code !== null) throw refusal(code, error);
          // The answer was lost. A proposal that is gone proves the withdraw arrived.
          const found = await d.api.proposalDetail(row.id).then(() => "there", serverCode);
          if (found !== "unknown_proposal") {
            throw new ApprovalActionError(
              "refused",
              found === "there" ? "The proposal is still waiting. Try again." : UNANSWERED,
            );
          }
        }
        if (!d.openDraft(proposalRejectText(row, note))) {
          throw new ApprovalActionError(
            "editor_full",
            "The proposal was withdrawn, but this window has no room for the draft to VIKI.",
          );
        }
      } else {
        throw new ApprovalActionError("not_supported", "This action isn't available from here.");
      }
    } finally {
      d.changed();
    }
  };
}
