/** The chats one chat handed work to, right under its row in Live now or in the dated list
 * (`state/handedOver.ts` says who stands here). One is always in sight; several fold behind a line
 * that counts them and shows whose they are. The rows are Live now's own. */
import { type ReactElement, type ReactNode, useRef } from "react";
import { tf } from "../../i18n/t";
import { agentLabel, CHAT_AGENTS } from "../../state/chatAgents";
import { handedAtWork, orderHanded } from "../../state/handedOver";
import type { LiveNowRow } from "../../state/liveNow";
import { AgentIcon } from "../AgentMark/AgentMark";
import { Icon } from "../Icon/Icon";
import { LiveNowItem, useFocusWhenGone } from "./LiveNow";
import "./HandedOver.css";

export interface HandedOverProps {
  /** The chat that asked, and its name. */
  askerId: string;
  asker: string;
  rows: readonly LiveNowRow[];
  /** Whether several show their rows. */
  open: boolean;
  nowMs: number;
  onToggle(): void;
  /** A row's ⋯ menu. */
  menu(row: LiveNowRow): ReactNode;
}

export function HandedOver({ rows, menu, nowMs, ...line }: HandedOverProps): ReactElement {
  const several = rows.length > 1;
  return (
    <div className="handed-over">
      {several ? <HandedOverLine {...line} rows={rows} /> : null}
      {!several || line.open
        ? orderHanded(rows).map((row) => (
            <LiveNowItem key={row.key} row={row} nowMs={nowMs} waiting={false} menu={menu(row)} />
          ))
        : null}
    </div>
  );
}

function HandedOverLine({
  askerId,
  asker,
  rows,
  open,
  onToggle,
}: Omit<HandedOverProps, "nowMs" | "menu">): ReactElement {
  const ref = useRef<HTMLButtonElement>(null);
  useFocusWhenGone(ref);
  const agents = CHAT_AGENTS.filter((agent) =>
    rows.some(({ who }) => who?.kind === "chat" && who.provider === agent),
  );
  const atWork = rows.filter(handedAtWork).length;
  const by = { chat: asker, agents: agents.map(agentLabel).join(", ") };
  return (
    <button
      ref={ref}
      type="button"
      className="handed-over-line"
      data-asked-by={askerId}
      aria-expanded={open}
      onClick={onToggle}
    >
      <Icon name="chevron" size={12} />
      {agents.map((agent) => (
        <AgentIcon key={agent} agent={agent} size={14} />
      ))}
      <span>
        {tf("handover.group.title", { count: rows.length })}{" "}
        <span className="sr-only">{tf("handover.group.by", by)}</span>
        {atWork > 0 ? ` · ${tf("handover.at_work", { count: atWork })}` : null}
      </span>
    </button>
  );
}
