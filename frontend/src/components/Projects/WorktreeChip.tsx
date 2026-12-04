/** "{name} · {stage word}" as one button that opens the worktree's page. */
import type { ReactElement } from "react";
import type { Stage } from "../../state/stage";
import { STAGE_WORD, StageMark } from "./StageMark";

export interface WorktreeChipProps {
  worktreeId: string;
  name: string;
  stage: Stage;
  onOpen: (worktreeId: string) => void;
}

export function WorktreeChip({ worktreeId, name, stage, onOpen }: WorktreeChipProps): ReactElement {
  return (
    <button
      type="button"
      className="worktree-chip"
      aria-label={`${name} · ${STAGE_WORD[stage]}`}
      onClick={() => onOpen(worktreeId)}
    >
      <span>{name}</span>
      <span aria-hidden="true">{" · "}</span>
      <StageMark stage={stage} />
    </button>
  );
}
