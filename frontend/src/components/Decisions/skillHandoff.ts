/**
 * Hand-off text generators for skill proposals: apply (protected policy) and trial runs.
 * These builders generate the exact messages sent to the model when a skill proposal
 * is approved (protected policy) or trialed (dry run).
 */
import type { ChatAgent } from "../../state/chatAgents";
import type { SkillProposalDetail } from "../../state/skillProposalsApi";
import { SKILL_TRIGGER_WORDS } from "../../state/skillProposalsApi";
import { fenceFor } from "./handoff";

export const SKILL_APPLY_NOTE =
  "Approve opens a Claude Code draft. Review and send it to apply this skill.";

// Both Apply entry points install into .claude, using /retro on protected vaults.
// A trial only exercises the proposed text and follows the user's default agent.
export function skillApplyDraft(detail: SkillProposalDetail): [text: string, agent: ChatAgent] {
  return [applyHandoffText(detail), "claude"];
}

/**
 * Generate hand-off text for applying an approved skill proposal through the /retro flow.
 * Branches on detail.policy: "protected" uses the protected policy text,
 * other policies use the create/replace text.
 */
export function applyHandoffText(detail: SkillProposalDetail): string {
  const r12 = detail.revision.slice(0, 12);
  const b12 = (detail.base_revision ?? "").slice(0, 12);
  const isNew = detail.base_revision === null;
  const body = detail.text;
  const bodyTrimmed = body.endsWith("\n") ? body.slice(0, -1) : body;
  const fence = fenceFor(body);
  const sessions = detail.sessions.join(", ");
  const triggerWords = SKILL_TRIGGER_WORDS[detail.trigger];
  const block = `${fence}SKILL.md\n${bodyTrimmed}\n${fence}`;
  // The file ends with one line break, so only such a text has the file's hash.
  const hash = /[^\n]\n$/.test(body) ? ` Its sha256 should start with ${r12} afterwards.` : "";

  if (detail.policy === "protected") {
    const targetLine = isNew
      ? `Target: .claude/skills/${detail.name}/SKILL.md, a new skill.${hash}`
      : `Target: .claude/skills/${detail.name}/SKILL.md, replacing the version whose sha256 starts with ${b12}.${hash}`;

    return [
      "Apply an approved skill proposal through your /retro flow. I approved it in VIKI Agent's Approvals.",
      targetLine,
      `Evidence: ${triggerWords}; chats ${sessions}.`,
      "Record it as approved in today's retro report, write the file with exactly the content below, ending with one line break, and commit it on its own (viki(retro): …).",
      "",
      block,
    ].join("\n");
  } else {
    const createLine = isNew
      ? `Create .claude/skills/${detail.name}/SKILL.md in this vault with exactly the content below, ending with one line break.${hash} Change nothing else.`
      : `Create .claude/skills/${detail.name}/SKILL.md in this vault with exactly the content below, ending with one line break, replacing the version whose sha256 starts with ${b12}.${hash} Change nothing else.`;

    return [
      createLine,
      `I approved this skill proposal in VIKI Agent's Approvals. Evidence: ${triggerWords}; chats ${sessions}.`,
      "",
      block,
    ].join("\n");
  }
}

/**
 * Generate hand-off text for a trial run of a proposed skill.
 * Trial runs are dry runs that follow the skill's instructions without creating or changing files.
 */
export function trialHandoffText(detail: SkillProposalDetail): string {
  const body = detail.text;
  const bodyTrimmed = body.endsWith("\n") ? body.slice(0, -1) : body;
  const fence = fenceFor(body);
  const block = `${fence}SKILL.md\n${bodyTrimmed}\n${fence}`;

  return [
    `Dry run of a proposed skill that is not installed: ${detail.name}. Follow the SKILL.md below as if it were installed, on the task after it. Do not create or change any file.`,
    "",
    block,
    "",
    "Task: ",
  ].join("\n");
}
