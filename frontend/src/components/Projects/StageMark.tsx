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
  ready_to_merge: t("projects.stage.ready_to_merge"),
  in_review: t("projects.stage.in_review"),
  merged: t("projects.stage.merged"),
  missing: t("projects.stage.missing"),
  setting_up: t("projects.stage.setting_up"),
  idle: t("projects.stage.idle"),
};

/** Pull request stages show a glyph: filled when it can merge, open while it is in review. */
const GLYPH: Partial<Record<Stage, string>> = { ready_to_merge: "◆", in_review: "◇" };

const MARK: Partial<Record<Stage, LiveNowState>> = {
  needs_you: "needs",
  working: "working",
  merged: "done",
  missing: "failed",
};

export interface StageMarkProps {
  stage: Stage;
  /** One-line rows: the word stays for screen readers only. */
  quiet?: boolean;
}

export function StageMark({ stage, quiet }: StageMarkProps): ReactElement {
  const mark = MARK[stage];
  const glyph = GLYPH[stage];
  return (
    <span className="stage-mark" data-stage={stage}>
      {mark ? <StateMark state={mark} word="" /> : null}
      {glyph ? <span aria-hidden="true">{glyph}</span> : null}
      <span className={quiet ? "sr-only" : undefined}>{STAGE_WORD[stage]}</span>
    </span>
  );
}
