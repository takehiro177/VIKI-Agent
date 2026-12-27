/** Prevents this app from resuming a session already open in another process, which could corrupt its transcript. The card offers a fork or close action, turns a choice off only while it is on its way, and renders holder details as text. */
import { type ReactElement, useState } from "react";
import type { SessionBlockedData } from "../../protocol";
import { entrypointBadge } from "../../state/entrypoint";
import "./Cards.css"; // .card, .card-head, .card-question, .card-actions, reused rather than a second shell
import "./Errors.css";

export interface BlockedCardProps {
  data: SessionBlockedData;
  /** Omitted where no fork can start. */
  onFork?: () => void;
  /** Whether a fork of this chat is armed. Without it, one press of the fork button is all. */
  forkArmed?: boolean;
  /** Settles once the close is answered, applied or not. */
  onClose: () => unknown;
}

export function BlockedCard({ data, onFork, forkArmed, onClose }: BlockedCardProps): ReactElement {
  const [forked, setForked] = useState(false);
  const [closing, setClosing] = useState(false);
  const where = entrypointBadge(data.holder.entrypoint);

  function fork(): void {
    setForked(true);
    onFork?.();
  }

  function close(): void {
    setClosing(true);
    void Promise.resolve(onClose()).finally(() => setClosing(false));
  }

  return (
    <div className="card">
      <div className="card-head">
        <span className="chip">In use</span>
        <span className="blocked-holder">{`${where} · pid ${data.holder.pid}`}</span>
      </div>
      <div className="card-question jp">{`This conversation is still open in ${where}`}</div>
      <div className="blocked-line jp">
        Writing from both places can corrupt the record
        {onFork ? ", so continue in a fork here." : "."}
      </div>
      <div className="card-actions jp">
        {onFork ? (
          <button
            type="button"
            className="btn go"
            disabled={closing || (forkArmed ?? forked)}
            onClick={fork}
          >
            Continue in a fork
          </button>
        ) : null}
        <button type="button" className="btn txt" disabled={closing} onClick={close}>
          Close
        </button>
      </div>
    </div>
  );
}
