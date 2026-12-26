/** The waiting list at the top of the left rail: the chats, Bot chats, routine runs, terminals, Bot
 * threads, Kanban cards and proposals that need the user, finished, or are still going, under one
 * heading per group. `placeLiveNow` (`state/liveNow.ts`) groups and orders the rows; this draws
 * them in the order it gets them, with no clock of its own. Needs you stands alone and the other
 * groups share one box, so the stylesheet can scroll them apart and keep Needs you in view. Only a
 * Needs you row draws its second line, and a short rail hides it there; every row has it as its
 * tooltip and in its description. A row's
 * ⋯ menu is the one `chatMenu` gives for it (a chat's, as in the dated list), else its own Stop and
 * Close. Session text renders as text nodes only. */
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { type ReactElement, type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { t, tf } from "../../i18n/t";
import { SESSION_COLOR_LABELS } from "../../state/accentLabels";
import type { LiveNowKind, LiveNowRow, LiveNowWho, PlacedLiveNow } from "../../state/liveNow";
import { timeLabel } from "../../state/rows";
import { howLong } from "../../state/shortAge";
import { AgentIcon, ChatMark } from "../AgentMark/AgentMark";
import { Icon, type IconName } from "../Icon/Icon";
import { StateMark } from "./StateMark";
import "./LiveNow.css";

type Groups = PlacedLiveNow<LiveNowRow>["groups"];

export interface LiveNowProps {
  groups: Groups;
  nowMs: number;
  /** A chat row's whole menu; null for a row with none, which draws its own. */
  chatMenu?(row: LiveNowRow): ReactNode;
}

/** Kinds whose rows can be closed; the others are only opened. */
type Closable = "chat" | "bot" | "routine" | "terminal";
type KindMark = { icon: IconName | null; word: string };

/** The mark beside a title and the words that name the kind. A new kind adds one entry here. */
const KIND_MARK: Record<Closable, KindMark & { closeWord: string }> &
  Record<Exclude<LiveNowKind, Closable>, KindMark & { closeWord?: never }> = {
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
  thread: { icon: "threads", word: t("live_now.kind.thread") },
  card: { icon: "kanban", word: t("live_now.kind.card") },
  proposal: { icon: "shield", word: t("live_now.kind.proposal") },
};

export function LiveNow({ groups, nowMs, chatMenu }: LiveNowProps): ReactElement | null {
  if (groups.length === 0) return null;
  const rest = groups.filter((entry) => entry.group !== "needs");

  return (
    <section className="live-now" aria-label={t("live_now.title")}>
      {groups
        .filter((entry) => entry.group === "needs")
        .map((entry) => (
          <LiveNowSection key={entry.group} entry={entry} nowMs={nowMs} chatMenu={chatMenu} />
        ))}
      {rest.length > 0 ? (
        <div className="live-now-rest">
          {rest.map((entry) => (
            <LiveNowSection key={entry.group} entry={entry} nowMs={nowMs} chatMenu={chatMenu} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function LiveNowSection({
  entry,
  nowMs,
  chatMenu,
}: {
  entry: Groups[number];
  nowMs: number;
  chatMenu: LiveNowProps["chatMenu"];
}): ReactElement {
  return (
    <div className="live-now-group" data-group={entry.group}>
      <h2 className="live-now-head">
        {t(`live_now.group.${entry.group}`)}{" "}
        <span className="live-now-count">{entry.rows.length}</span>
      </h2>
      {entry.rows.map((row) => (
        <LiveNowItem
          key={row.key}
          row={row}
          nowMs={nowMs}
          waiting={entry.group === "needs"}
          menu={chatMenu?.(row)}
        />
      ))}
    </div>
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
  /** A Needs you row, which shows its second line. */
  waiting: boolean;
  menu: ReactNode;
}

/** The focus after its row went. A row that changed group is drawn anew there, so the focus goes
 * with it; else it goes to the row now in its place, or to the first chat of the list below. */
function focusAfter(key: string, at: number): void {
  if (document.activeElement !== document.body) return;
  const rows = [...document.querySelectorAll<HTMLElement>("[data-live-key]")];
  const row = rows.find((item) => item.dataset.liveKey === key) ?? rows[at] ?? rows.at(-1);
  const next =
    row?.querySelector<HTMLElement>(".live-now-open") ??
    document.querySelector<HTMLElement>(".rail-sessions .sess");
  next?.focus();
}

function LiveNowItem({ row, nowMs, waiting, menu }: LiveNowItemProps): ReactElement {
  const itemRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const item = itemRef.current;
    return () => {
      // An open menu is drawn outside the row and has the focus itself.
      const menuOpen = item?.querySelector('[aria-expanded="true"]');
      if (!item || !(menuOpen || item.contains(document.activeElement))) return;
      const key = item.dataset.liveKey ?? "";
      const at = [...document.querySelectorAll("[data-live-key]")].indexOf(item);
      // The new rows are drawn by the end of this commit.
      queueMicrotask(() => focusAfter(key, at));
    };
  }, []);
  const lineId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Held here, not inside Radix, so opening renders this row again: the portal target below is
  // read from the trigger, which does not exist yet on the row's first render.
  const [menuOpen, setMenuOpen] = useState(false);
  const mark = KIND_MARK[row.kind];
  const { onStop, onClose } = row;
  const hasMenu = onStop !== undefined || onClose !== undefined;
  const detail = [row.caption, row.line].filter(Boolean).join(" · ");

  return (
    <div
      ref={itemRef}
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
        title={detail || undefined}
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
          {row.since ? (
            <span
              className="live-now-time"
              title={tf("live_now.since", { time: timeLabel(row.since, nowMs) })}
            >
              {howLong(row.since, nowMs)}
            </span>
          ) : (
            <span className="live-now-time" />
          )}
        </span>
        {waiting ? (
          <span className="live-now-sub">
            <span className="live-now-caption">{row.caption}</span>
            {row.caption && row.line ? (
              <span className="live-now-sep" aria-hidden="true">
                ·
              </span>
            ) : null}
            <span className="live-now-line" id={lineId}>
              {row.line}
            </span>
          </span>
        ) : (
          <span className="sr-only" id={lineId}>
            {detail}
          </span>
        )}
      </button>
      {menu || hasMenu ? (
        <span className="live-now-actions">
          {menu || (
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
          )}
        </span>
      ) : null}
    </div>
  );
}
