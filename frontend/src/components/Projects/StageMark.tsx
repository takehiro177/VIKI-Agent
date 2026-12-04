/** A worktree stage as its mark and its word. The word always shows, so colour is never the only
 * signal. The mark reuses `StateMark`: needs you is a question, working a dot, merged a check,
 * missing a blocked icon; setting up and idle are the word only. */
import type { ReactElement } from "react";
import { t } from "../../i18n/t";
import type { LiveNowState } from "../../state/liveNow";
import type { Stage } from "../../state/stage";
import { StateMark } from "../LeftRail/StateMark";

/** The stage words, from the Projects catalog. */
export const STAGE_WORD: Record<Stage, string> = {
  needs_you: t("projects.stage.needs_you"),
  working: t("projects.stage.working"),
  merged: t("projects.stage.merged"),
  missing: t("projects.stage.missing"),
  setting_up: t("projects.stage.setting_up"),
  idle: t("projects.stage.idle"),
};

const MARK: Partial<Record<Stage, LiveNowState>> = {
  needs_you: "needs",
  working: "working",
  merged: "done",
  missing: "failed",
};

export interface StageMarkProps {
  stage: Stage;
}

export function StageMark({ stage }: StageMarkProps): ReactElement {
  const mark = MARK[stage];
  return (
    <span className="stage-mark" data-stage={stage}>
      {mark ? <StateMark state={mark} word="" /> : null}
      <span>{STAGE_WORD[stage]}</span>
    </span>
  );
}
