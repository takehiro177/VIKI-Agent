/**
 * The two cues App derives from the chat in front's turns. Every consumer that re-reads after a
 * reply (the git chip, the Context page, the plan-limit meter, the Files tab's written files)
 * takes `replyLanded`; one that must also read at a turn's start (the Connectors tab) takes
 * `liveTurn`. App derives no other refresh cue from `turns`: a turn count or a last-finished id
 * that includes history turns also moves when an older history page is prepended
 * (sessionReducer.ts's applyHistoryPage), re-reading with nothing new to read.
 */
import type { Turn } from "./view";

export interface TurnCues {
  /** The id of the newest live turn that is not running (finished, failed or stopped), else "".
   * It changes once when a live reply lands; never at a turn's start, never on a history page,
   * and never when a steer folds into the running turn (that turn closes as `steered`, with no
   * reply landed). */
  replyLanded: string;
  /** "running" while the newest turn is a live, running one, else "idle". */
  liveTurn: "running" | "idle";
}

export function turnCues(turns: readonly Turn[] | undefined): TurnCues {
  const last = turns?.at(-1);
  return {
    replyLanded:
      turns?.findLast((turn) => !turn.history && !turn.steered && turn.status !== "running")?.id ??
      "",
    liveTurn: last && !last.history && last.status === "running" ? "running" : "idle",
  };
}
