/** "{name} · {stage word}" as one button that opens the worktree's page. */
import type { ReactElement, ReactNode } from "react";
import type { Stage } from "../../state/stage";
import { STAGE_WORD, StageMark } from "./StageMark";

export interface WorktreeChipProps {
  worktreeId: string;
  name: string;
  stage: Stage;
  /** Extra facts after the stage (a PR word, checks), drawn as the given node, never parsed. */
  facts?: ReactNode;
  /** The facts as words, for the button's name: `aria-label` replaces the content as the name, so
   * a screen reader hears the facts only through this. Appended to "{name} · {stage}". */
  factsLabel?: string;
  title?: string;
  onOpen: (worktreeId: string) => void;
}

export function WorktreeChip({
  worktreeId,
  name,
  stage,
  facts,
  factsLabel,
  title,
  onOpen,
}: WorktreeChipProps): ReactElement {
  return (
    <button
      type="button"
      className="worktree-chip"
      aria-label={`${name} · ${STAGE_WORD[stage]}${factsLabel ? ` · ${factsLabel}` : ""}`}
      title={title}
      onClick={() => onOpen(worktreeId)}
    >
      <span className="worktree-chip-name">{name}</span>
      <span aria-hidden="true">{" · "}</span>
      <StageMark stage={stage} />
      {facts === undefined ? null : <span className="worktree-chip-facts">{facts}</span>}
    </button>
  );
}
