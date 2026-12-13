/** The Live now section of the left rail: one row per chat, Bot chat or routine run that needs
 * the user or is still going, and one per open terminal. App builds and orders the rows (`state/liveNow.ts`); this draws them
 * in the order it gets them, with no clock of its own. Session text renders as text nodes only. */
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { type ReactElement, useId, useRef, useState } from "react";
import { t, tf } from "../../i18n/t";
import { SESSION_COLOR_LABELS } from "../../state/accentLabels";
import {
  type LiveNowKind,
  type LiveNowRow,
  type LiveNowWho,
  liveNowAttention,
} from "../../state/liveNow";
import { timeLabel } from "../../state/rows";
import { AgentIcon, ChatMark } from "../AgentMark/AgentMark";
import { Icon, type IconName } from "../Icon/Icon";
import { StateMark } from "./StateMark";
import "./LiveNow.css";

export interface LiveNowProps {
  rows: readonly LiveNowRow[];
  nowMs: number;
}

/** The mark beside a title and the words that name the kind. A new kind adds one entry here. */
const KIND_MARK: Record<LiveNowKind, { icon: IconName | null; word: string; closeWord: string }> = {
  chat: { icon: null, word: "", closeWord: t("live_now.close") },
  bot: { icon: "bots", word: t("live_now.kind.bot"), closeWord: t("live_now.close") },
  routine: {
    icon: "routines",
    word: t("live_now.kind.routine"),
    closeWord: t("live_now.close"),
  },
  terminal: {
    icon: "terminal",
    word: t("live_now.kind.terminal"),
    closeWord: t("terminals.end"),
  },
};

export function LiveNow({ rows, nowMs }: LiveNowProps): ReactElement | null {
  if (rows.length === 0) return null;
  const attention = liveNowAttention(rows);
  const need =
    attention === 0
      ? ""
      : ` · ${attention === 1 ? t("live_now.need_you.one") : tf("live_now.need_you.many", { count: attention })}`;

  return (
    <section className="live-now" aria-label={t("live_now.title")}>
      <h2 className="live-now-head">
        {t("live_now.title")}
        {need ? <span className="live-now-need">{need}</span> : null}
      </h2>
      {rows.map((row) => (
        <LiveNowItem key={row.key} row={row} nowMs={nowMs} />
      ))}
    </section>
  );
}

function WhoMark({ who }: { who: LiveNowWho }): ReactElement {
  return who.kind === "agent" ? (
    <AgentIcon agent={who.agent} size={14} {...(who.label ? { label: who.label } : {})} />
  ) : (
    <ChatMark
      model={who.model}
      size={14}
      {...(who.connection ? { connection: who.connection } : {})}
      {...(who.provider ? { provider: who.provider } : {})}
    />
  );
}

interface LiveNowItemProps {
  row: LiveNowRow;
  nowMs: number;
}

function LiveNowItem({ row, nowMs }: LiveNowItemProps): ReactElement {
  const lineId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Held here, not inside Radix, so opening renders this row again: the portal target below is
  // read from the trigger, which does not exist yet on the row's first render.
  const [menuOpen, setMenuOpen] = useState(false);
  const mark = KIND_MARK[row.kind];
  const time = row.since ? timeLabel(row.since, nowMs) : "";
  const { onStop, onClose } = row;
  const hasMenu = onStop !== undefined || onClose !== undefined;

  return (
    <div
      className="live-now-row"
      data-live-key={row.key}
      data-kind={row.kind}
      data-state={row.state}
      data-selected={row.selected ? "true" : undefined}
    >
      {row.color ? (
        <span
          className="live-now-color"
          data-color={row.color}
          style={{ backgroundColor: `var(--label-${row.color})` }}
          role="img"
          aria-label={`${SESSION_COLOR_LABELS[row.color]} color label`}
        />
      ) : null}
      <button
        type="button"
        className="live-now-open"
        aria-current={row.selected ? "true" : undefined}
        aria-describedby={lineId}
        onClick={row.onOpen}
      >
        <span className="live-now-top">
          <StateMark state={row.state} />
          {mark.icon || row.who ? (
            <span className="live-now-kind">
              {row.who ? (
                <WhoMark who={row.who} />
              ) : mark.icon ? (
                <Icon name={mark.icon} size={14} />
              ) : null}
              {mark.word ? <span className="sr-only">{mark.word}</span> : null}
            </span>
          ) : null}
          <span className="live-now-title">{row.title}</span>
          <span className="live-now-time">{time}</span>
        </span>
        <span className="live-now-sub">
          <span className="live-now-caption">{row.caption}</span>
          {row.caption && row.line ? (
            <span className="live-now-sep" aria-hidden="true">
              ·
            </span>
          ) : null}
          <span className="live-now-line" id={lineId} title={row.line}>
            {row.line}
          </span>
        </span>
      </button>
      {hasMenu ? (
        <Dropdown.Root open={menuOpen} onOpenChange={setMenuOpen} modal={false}>
          <Dropdown.Trigger
            ref={triggerRef}
            className="live-now-more"
            aria-label={tf("live_now.actions_label", { title: row.title })}
          >
            ⋯
          </Dropdown.Trigger>
          {/* Portalled so the rail's scroll box (`.rail-live`) cannot clip it; into the drawer
              when the rail is one, because the drawer is modal and owns focus and Escape. */}
          <Dropdown.Portal container={triggerRef.current?.closest<HTMLElement>(".rail-drawer")}>
            <Dropdown.Content
              className="live-now-menu menu-panel"
              align="end"
              sideOffset={6}
              collisionPadding={8}
            >
              {onStop ? (
                <Dropdown.Item className="mi" onSelect={() => onStop()}>
                  {t("live_now.stop")}
                </Dropdown.Item>
              ) : null}
              {onClose ? (
                <Dropdown.Item className="mi live-now-close" onSelect={() => onClose()}>
                  {mark.closeWord}
                </Dropdown.Item>
              ) : null}
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
      ) : null}
    </div>
  );
}
