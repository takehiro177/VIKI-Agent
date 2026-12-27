/**
 * NeedsYou: the right rail's one line about what waits for the user: the window's count and
 * **Decide**, which opens where it is answered. `total` is that one count, which App takes from
 * the left rail's list; the heading, the region's name and the pulse use it. `urgent` picks the
 * loud look. The footer (the desktop-notice offer) sits under the line. Nothing renders while
 * `total` is 0.
 *
 * `proposalLine` lives here too: the words App gives a proposal's row in that list.
 */
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import type { Key } from "../../i18n";
import { t, tf } from "../../i18n/t";
import type { ProposalNeed } from "../../state/needsYou";
import { QUESTION_STATUS_LABELS } from "../Decisions/approvalKinds";
import { Icon } from "../Icon/Icon";
import "./NeedsYou.css";

export interface NeedsYouProps {
  total: number;
  urgent: boolean;
  onDecide?: () => void;
  footer?: ReactNode;
}

/** `<ref|relative_id|"Decision">`: the field that names where a proposal came from differs by
 * kind; a question proposal always comes from Decision itself. */
function sourceOf(item: ProposalNeed): string {
  if (item.kind === "skill_proposal") return item.relative_id;
  if (item.kind === "question_proposal" || item.kind === "action_proposal") return "Decision";
  return item.ref;
}

/** The chip word after the `·`. A question proposal shares Approvals' own
 * `QUESTION_STATUS_LABELS` (its "open" reads "Being tried", the same word DecisionSection shows,
 * not the generic "Proposed" the i18n chip catalog gives every other kind's "open"); a change
 * proposal always reads "Vault change" here regardless of state (Approvals' own
 * `CHANGE_STATUS_LABELS` carries the state word there instead), and an action proposal
 * "Save as an action"; a vault or skill proposal keeps
 * that unchanged i18n chip word. */
function chipWord(item: ProposalNeed): string {
  if (item.kind === "question_proposal") return QUESTION_STATUS_LABELS[item.state];
  if (item.kind === "change_proposal") return "Vault change";
  if (item.kind === "action_proposal") return "Save as an action";
  return t(`decisions.chip.${item.state}` as Key);
}

/** A proposal row's meta line: where it comes from and what it is. */
export function proposalLine(item: ProposalNeed): string {
  return `${sourceOf(item)} · ${chipWord(item)}`;
}

export function NeedsYou({ total, urgent, onDecide, footer }: NeedsYouProps): ReactElement | null {
  const previousCount = useRef<number | null>(null);
  const [pulse, setPulse] = useState(0);
  useEffect(() => {
    if (previousCount.current !== null && total > previousCount.current) {
      setPulse((current) => current + 1);
    }
    previousCount.current = total;
  }, [total]);

  if (total === 0) return null;

  return (
    <section
      className="rail-section needs-you"
      aria-label={tf("shell.needs_you.region", { n: total })}
    >
      <div
        className={`needs-you-band ${urgent ? "needs-you-band--urgent" : "needs-you-band--subdued"}`}
      >
        {pulse > 0 ? <span className="needs-you-pulse" key={pulse} aria-hidden="true" /> : null}
        <div className="rail-section-head">
          <Icon name="shield" />
          <span className="lbl">Needs you</span>
          <span
            className={`rail-section-count ${urgent ? "attention-count" : "rail-section-count--dim"}`}
          >
            {total}
          </span>
          {onDecide ? (
            <button type="button" className="need-open" onClick={onDecide}>
              Decide <span aria-hidden="true">›</span>
            </button>
          ) : null}
        </div>
      </div>
      {footer ? <div className="needs-you-footer">{footer}</div> : null}
    </section>
  );
}
