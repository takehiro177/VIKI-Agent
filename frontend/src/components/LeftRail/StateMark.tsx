/** One state as a small mark with its word for assistive tech. Live now rows draw it, and tab
 * rows can, so a state reads the same wherever it shows. The palette is monochrome, so each state
 * has its own shape; working is a dot, not an icon. */
import type { ReactElement } from "react";
import { t } from "../../i18n/t";
import type { LiveNowState } from "../../state/liveNow";
import { Icon, type IconName } from "../Icon/Icon";
import "./StateMark.css";

const STATE_WORD: Record<LiveNowState, string> = {
  needs: t("live_now.state.needs"),
  working: t("live_now.state.working"),
  failed: t("live_now.state.failed"),
  done: t("live_now.state.done"),
  ready: t("live_now.state.ready"),
};

const STATE_ICON = {
  needs: "question",
  failed: "statusBlocked",
  done: "check",
  ready: "statusTodo",
} as const satisfies Partial<Record<LiveNowState, IconName>>;

export interface StateMarkProps {
  state: LiveNowState;
  /** The icon's size in px; the working dot keeps its own. */
  size?: 14 | 16 | 20;
  /** Words to say in place of the state's own, such as a terminal's "Needs input". */
  word?: string;
}

export function StateMark({ state, size = 14, word }: StateMarkProps): ReactElement {
  return (
    <span className="state-mark" data-state={state}>
      {state === "working" ? (
        <span className="state-mark-dot breathe" aria-hidden="true" />
      ) : (
        <Icon name={STATE_ICON[state]} size={size} />
      )}
      <span className="sr-only">{word ?? STATE_WORD[state]}</span>
    </span>
  );
}
