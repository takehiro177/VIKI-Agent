/** A Bot's cards in its Home, grouped by state. The parent owns the fold state and the rows of the
 * Needs you group (Kanban's answer controls); this view draws the fold heads, the other groups'
 * rows and the "Show N more" step, and calls back for every action. */
import { type ReactElement, type ReactNode, useId, useState } from "react";
import { t, tf } from "../../i18n/t";
import { Icon } from "../Icon/Icon";
import type { KanbanCard } from "../Kanban/kanbanCards";
import { StateMark } from "../LeftRail/StateMark";
import { WorktreeChip } from "../Projects/WorktreeChip";
import {
  type BotCardGroup,
  type BotCardGroupId,
  HOME_FOLD,
  homeFoldDefault,
  shownRows,
} from "./botHomeGroups";
import { type CardWorktree, chipFacts } from "./botHomeWork";
import { CheckGlyph } from "./CheckGlyph";
import "./BotHome.css";

export interface BotHomeCardsProps {
  groups: readonly BotCardGroup[];
  /** Stored folds by key; a key that is missing takes `homeFoldDefault`. */
  folds: ReadonlyMap<string, boolean>;
  onFold: (key: string, open: boolean) => void;
  /** The Needs you group's body for the cards to show; the parent passes Kanban's answer controls. */
  renderNeeds: (cards: readonly KanbanCard[]) => ReactNode;
  /** The newest run's chat for a card, or null when there is none to open. */
  chatOf: (ref: string) => string | null;
  onOpenChat: (sessionId: string) => void;
  onOpenNote: (ref: string) => void;
  /** The worktree to show as a chip under a working or planned card, or null for none. */
  worktreeOf?: ((ref: string) => CardWorktree | null) | undefined;
  /** The words under a working card that started by itself, or null/empty for none. */
  autoOf?: ((ref: string) => string | null) | undefined;
  /** A closed card's one-line result, or empty for none. */
  resultOf?: ((ref: string) => string) | undefined;
  onOpenWorktree?: ((workspaceId: string, worktreeId: string) => void) | undefined;
  onExpand?: ((id: BotCardGroupId) => void) | undefined;
}

const CHECK_WORD = {
  failed: t("work_tab.tree.checks_failed"),
  passed: t("work_tab.tree.checks_passed"),
  running: t("work_tab.tree.checks_running"),
} as const;

const GROUP_TITLE: Record<BotCardGroupId, string> = {
  needs: t("bots.home.group.needs"),
  working: t("bots.home.group.working"),
  planned: t("bots.home.group.planned"),
  closed: t("bots.home.group.closed"),
};

/** A card's worktree as one chip: name, stage, then the PR words and the checks glyph. Names and
 * facts are text nodes. */
export function BotHomeChip({
  worktree,
  onOpen,
}: {
  worktree: CardWorktree;
  onOpen: (workspaceId: string, worktreeId: string) => void;
}): ReactElement {
  const { text, checks } = chipFacts(worktree);
  // The text gets its own span so it truncates while the glyph keeps its size.
  const facts =
    text === "" && checks === null ? undefined : (
      <>
        {text === "" ? null : <span className="bot-home-chip-facts-text">{text}</span>}
        {checks === null ? null : <CheckGlyph state={checks} label={CHECK_WORD[checks]} />}
      </>
    );
  // The button's name replaces its content, so the facts and the checks' word go in it too.
  const factsLabel = [text, checks === null ? "" : CHECK_WORD[checks]]
    .filter((word) => word !== "")
    .join(" · ");
  return (
    <div className="bot-home-chip">
      <WorktreeChip
        worktreeId={worktree.worktreeId}
        name={worktree.name}
        stage={worktree.stage}
        facts={facts}
        factsLabel={factsLabel}
        title={t("bots.home.chip.open")}
        onOpen={(id) => onOpen(worktree.workspaceId, id)}
      />
    </div>
  );
}

type RowExtras = Pick<BotHomeCardsProps, "worktreeOf" | "autoOf" | "resultOf" | "onOpenWorktree">;

function CardRow({
  card,
  group,
  chat,
  onOpenChat,
  onOpenNote,
  worktreeOf,
  autoOf,
  resultOf,
  onOpenWorktree,
}: RowExtras & {
  card: KanbanCard;
  group: BotCardGroupId;
  chat: string | null;
  onOpenChat: (sessionId: string) => void;
  onOpenNote: (ref: string) => void;
}): ReactElement {
  const titleId = useId();
  const working = group === "working";
  const worktree =
    (working || group === "planned") && onOpenWorktree ? (worktreeOf?.(card.ref) ?? null) : null;
  const auto = working ? (autoOf?.(card.ref) ?? "") : "";
  const result = group === "closed" ? (resultOf?.(card.ref) ?? "") : "";
  const mark = group === "working" ? "working" : card.status === "done" ? "done" : null;
  return (
    <li className="bot-home-row">
      <span className="bot-home-row-mark">{mark ? <StateMark state={mark} /> : null}</span>
      <button
        type="button"
        id={titleId}
        className="bot-home-row-title"
        title={card.title}
        onClick={() => onOpenNote(card.ref)}
      >
        {card.title}
      </button>
      {group === "working" && chat ? (
        <button
          type="button"
          className="bot-home-row-chat"
          aria-describedby={titleId}
          onClick={() => onOpenChat(chat)}
        >
          {t("kanban.card.open_chat")}
        </button>
      ) : null}
      {worktree || auto !== "" || result !== "" ? (
        <div className="bot-home-row-extra">
          {worktree && onOpenWorktree ? (
            <BotHomeChip worktree={worktree} onOpen={onOpenWorktree} />
          ) : null}
          {auto !== "" ? <p className="bot-home-auto">{auto}</p> : null}
          {result !== "" ? <p className="bot-home-result">{result}</p> : null}
        </div>
      ) : null}
    </li>
  );
}

function Group({
  group,
  open,
  onFold,
  renderNeeds,
  chatOf,
  onOpenChat,
  onOpenNote,
  worktreeOf,
  autoOf,
  resultOf,
  onOpenWorktree,
  onExpand,
}: Omit<BotHomeCardsProps, "groups" | "folds"> & {
  group: BotCardGroup;
  open: boolean;
}): ReactElement {
  const [all, setAll] = useState(false);
  const bodyId = useId();
  const total = group.cards.length;
  const count = all ? total : shownRows(total);
  const shown = group.cards.slice(0, count);
  const hidden = total - count;
  return (
    <section className="bot-home-group" data-group={group.id}>
      <button
        type="button"
        className="bot-home-group-head lbl"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => onFold(HOME_FOLD(group.id), !open)}
      >
        <span className="bot-home-group-caret" aria-hidden="true">
          <Icon name="chevron" size={12} />
        </span>
        <span className="bot-home-group-title">{GROUP_TITLE[group.id]}</span>
        <span className="bot-home-group-count">{total}</span>
      </button>
      {open ? (
        <div id={bodyId} className="bot-home-group-body">
          {group.id === "needs" ? (
            renderNeeds(shown)
          ) : (
            <ul className="bot-home-group-list">
              {shown.map((card) => (
                <CardRow
                  key={card.ref}
                  card={card}
                  group={group.id}
                  chat={chatOf(card.ref)}
                  onOpenChat={onOpenChat}
                  onOpenNote={onOpenNote}
                  worktreeOf={worktreeOf}
                  autoOf={autoOf}
                  resultOf={resultOf}
                  onOpenWorktree={onOpenWorktree}
                />
              ))}
            </ul>
          )}
          {hidden > 0 ? (
            <button
              type="button"
              className="bot-home-more"
              onClick={() => {
                setAll(true);
                onExpand?.(group.id);
              }}
            >
              {tf("bots.home.showMore", { count: hidden })}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

export function BotHomeCards({
  groups,
  folds,
  onFold,
  renderNeeds,
  chatOf,
  onOpenChat,
  onOpenNote,
  worktreeOf,
  autoOf,
  resultOf,
  onOpenWorktree,
  onExpand,
}: BotHomeCardsProps): ReactElement {
  return (
    <div className="bot-home-groups">
      {groups
        .filter((group) => group.cards.length > 0)
        .map((group) => (
          <Group
            key={group.id}
            group={group}
            open={folds.get(HOME_FOLD(group.id)) ?? homeFoldDefault(group.id)}
            onFold={onFold}
            renderNeeds={renderNeeds}
            chatOf={chatOf}
            onOpenChat={onOpenChat}
            onOpenNote={onOpenNote}
            worktreeOf={worktreeOf}
            autoOf={autoOf}
            resultOf={resultOf}
            onOpenWorktree={onOpenWorktree}
            onExpand={onExpand}
          />
        ))}
    </div>
  );
}
