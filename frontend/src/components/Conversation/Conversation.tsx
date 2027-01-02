/** Render one session's turns in order, grouping adjacent tool and notice blocks so they stay in context. Auto-follow applies near the bottom; targeted block navigation stays scoped to its turn. Provider content uses the safe Markdown and text renderers. */

import * as Dropdown from "@radix-ui/react-dropdown-menu";
import {
  Fragment,
  memo,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { PartSessionContext } from "../../context/artifactContext";
import type { AgentProvider, TurnStatus } from "../../protocol";
import type { AgentChange, ChatTurns, PartStart } from "../../state/chatParts";
import type { ExcerptApi } from "../../state/excerptApi";
import { returnedId } from "../../state/handovers";
import { timeLabel } from "../../state/rows";
import type {
  Block,
  HandbackBlock,
  HandoverBlock,
  NoticeBlock,
  SessionView,
  ToolBlock,
  Turn,
} from "../../state/view";
import { NoticeRow, RoutingRow, ThoughtRow, ToolBlockRows } from "./Blocks";
import "./Conversation.css";
import { counted, t, tf } from "../../i18n/t";
import { agentLabel, CHAT_CAPABILITIES, viewAgent } from "../../state/chatAgents";
import { withoutSpokenAnswerRequest } from "../../voice/spokenAnswer";
import { AgentIcon } from "../AgentMark/AgentMark";
import { Avatar } from "../Avatar/Avatar";
import { useIdentity } from "../Avatar/identity";
import { Face } from "../Face/Face";
import { Icon } from "../Icon/Icon";
import { SourcesStrip } from "../Sources/SourcesStrip";
import { AttachmentImages } from "./AttachmentImages";
import { ChatMessage } from "./ChatMessage";
import { ExcerptText } from "./ExcerptText";
import { handoversAsText, type RenderHandovers } from "./Handovers";
import { Markdown } from "./Markdown";
import { withMentions } from "./Mentions";

/** What the name row over a sent message says when no display name is configured. */
const DEFAULT_USER_LABEL = "You";

/** Who wrote a message, and in which chat when it came from another one. */
const writtenIn = (agent: AgentProvider, title = ""): string =>
  title
    ? tf("chat_message.from", { agent: agentLabel(agent), title })
    : tf("handover.from", { agent: agentLabel(agent) });

export interface UserTurnProps {
  user: NonNullable<Turn["user"]>;
  nowMs: number;
  /** The user's `identity.display_name` setting; "You" when they have not set one. The
   * explicit `undefined` is what lets Conversation forward its own optional prop unchanged
   * under `exactOptionalPropertyTypes`. */
  userLabel?: string | undefined;
  /** With the active workspace's id, shows the vault excerpts in the text as citations
   * (ExcerptText.tsx); without either, the text is rendered as it always was. */
  excerptApi?: ExcerptApi | undefined;
  workspaceId?: string | undefined;
  onOpenVault?: ((ref: string, start: number) => void) | undefined;
}

/** Memoized on what it shows. App hands every render a new `nowMs`, which changes the label only
 * when the day does; without this, each streamed token re-rendered every message in the chat. */
export const UserTurn = memo(UserTurnRow, (before, after) => {
  const { nowMs: beforeMs, ...rest } = before;
  const { nowMs: afterMs, ...next } = after;
  const keys = new Set([...Object.keys(rest), ...Object.keys(next)]) as Set<keyof typeof rest>;
  return (
    [...keys].every((key) => rest[key] === next[key]) &&
    timeLabel(before.user.at, beforeMs) === timeLabel(after.user.at, afterMs)
  );
});

function UserTurnRow({
  user,
  nowMs,
  userLabel = DEFAULT_USER_LABEL,
  excerptApi,
  workspaceId,
  onOpenVault,
}: UserTurnProps): ReactElement {
  const identity = useIdentity();
  const heard = withoutSpokenAnswerRequest(user.text);
  const text = heard ?? user.text;
  // Another agent wrote this text: it never shows as the user's own bubble.
  const author = user.fromAgent ?? user.sentFrom?.agent;
  if (author)
    return (
      <div className="turn-from-agent">
        <div className="turn-from-name">
          <AgentIcon agent={author} size={16} />
          <span>{writtenIn(author, user.sentFrom?.title)}</span>
          <span className="turn-from-at">{timeLabel(user.at, nowMs)}</span>
        </div>
        <div className="turn-from-text jp">{text}</div>
      </div>
    );
  return (
    <div className="turn-user">
      <div className="user-turn jp">
        {user.command ? <span className="cmd-chip mono">{user.command}</span> : null}
        {heard !== null ? (
          <span className="voice-chip">
            <span aria-hidden="true">{t("handsfree.voice.tag")}</span>
            <span className="sr-only">{t("handsfree.voice.label")}</span>
          </span>
        ) : null}
        {excerptApi && workspaceId ? (
          <ExcerptText
            text={text}
            api={excerptApi}
            workspaceId={workspaceId}
            onOpenVault={onOpenVault}
            renderText={withMentions}
          />
        ) : (
          withMentions(text)
        )}
        {user.attachments?.length || user.unavailable_attachments?.length ? (
          <AttachmentImages
            attachments={user.attachments ?? []}
            unavailable={user.unavailable_attachments ?? []}
          />
        ) : null}
      </div>
      <div className="user-at">
        {[userLabel, timeLabel(user.at, nowMs)].filter(Boolean).join(" · ")}
      </div>
      {identity.userAvatarId ? (
        <Avatar
          name={userLabel}
          avatarId={identity.userAvatarId}
          accent="slate"
          shape="circle"
          size={20}
        />
      ) : null}
    </div>
  );
}

/** Everything a tool/notice panel does not swallow into itself: rendered one at a time, in
 * order, by `renderBlock`. */
type PlainBlock = Exclude<Block, ToolBlock | NoticeBlock | HandoverBlock | HandbackBlock>;

function isPanelBlock(block: Block): block is ToolBlock | NoticeBlock {
  return block.kind === "tools" || block.kind === "notice";
}

interface PanelItem {
  kind: "panel";
  /** The run's first block id: stable across re-renders as rows are appended to it. */
  id: string;
  blocks: (ToolBlock | NoticeBlock)[];
}

interface HandoverItem {
  kind: "handovers";
  id: string;
  /** Neighbouring handovers, or one wait for them. */
  blocks: HandoverBlock[] | [HandbackBlock];
}

interface PlainItem {
  kind: "plain";
  block: PlainBlock;
  /** Position in `turn.blocks`, so `renderBlock` can still tell the last block of the turn from
   * an interior one — grouping otherwise loses that once several blocks fold into one item. */
  index: number;
}

/** A turn the app opened already says how these ended, at its top: a `handover_result` in its
 * reply draws no second line for them. */
function replyBlocks(turn: Turn): readonly Block[] {
  if (!turn.returned) return turn.blocks;
  const named = new Set(turn.returned.map(([handover]) => handover));
  return turn.blocks.map((block) => {
    if (block.kind === "handover") named.delete(block.handover); // a follow-up has its own result
    return block.kind === "handback" && block.done
      ? { ...block, states: block.states.filter((item) => !named.has(item.handover)) }
      : block;
  });
}

/** What stands where a message would in such a turn: the same line as after a wait. */
function returnedWait(turn: Turn): [HandbackBlock] {
  const states = (turn.returned ?? []).map(([handover, state]) => ({ handover, state }));
  return [{ kind: "handback", id: returnedId(turn), done: true, states }];
}

/** Folds every maximal run of ADJACENT "tools"/"notice" blocks into one `PanelItem`, in arrival
 * order, so they share one panel. */
function groupBlocks(blocks: readonly Block[]): (PanelItem | HandoverItem | PlainItem)[] {
  const items: (PanelItem | HandoverItem | PlainItem)[] = [];
  blocks.forEach((block, index) => {
    if (block.kind === "handback") {
      items.push({ kind: "handovers", id: block.id, blocks: [block] });
      return;
    }
    if (block.kind === "handover") {
      const last = items.at(-1);
      if (last?.kind === "handovers" && last.blocks[0]?.kind === "handover") {
        (last.blocks as HandoverBlock[]).push(block);
      } else {
        items.push({ kind: "handovers", id: block.id, blocks: [block] });
      }
      return;
    }
    if (!isPanelBlock(block)) {
      items.push({ kind: "plain", block, index });
      return;
    }
    const last = items.at(-1);
    if (last?.kind === "panel") {
      last.blocks.push(block);
    } else {
      items.push({ kind: "panel", id: block.id, blocks: [block] });
    }
  });
  return items;
}

/** Parsing itself runs in a worker under a deadline (Markdown.tsx), never on this thread, so
 * this memo is not what keeps a `text.delta` off the frame budget. What it still buys: a resumed
 * transcript arrives as a 20-turn page, ~250 blocks, and without a memo every delta would still
 * reconcile every one of them, not just re-render the block that actually changed.
 *
 * The wrapper sits at the call site rather than in Markdown.tsx because this is the only place
 * that renders hundreds of them at once (Cards renders exactly one plan). `text` and `streaming`
 * are plain values and `onOpenUrl` is App's `viki.actions.openUrl` off an object built once, so
 * a block that has stopped changing bails out for the rest of the session — including the
 * finished blocks of the turn that is still streaming, which `Reply`'s own memo cannot save. */
const MemoizedMarkdown = memo(Markdown);
const MemoizedToolBlockRows = memo(ToolBlockRows);
const MemoizedRoutingRow = memo(RoutingRow);

function renderBlock(
  block: PlainBlock,
  isLast: boolean,
  turnRunning: boolean,
  onOpenUrl: (url: string) => void,
  targetBlockId: string | undefined,
  onDraftMarkdown: ((content: string) => void) | undefined,
  live: boolean,
): ReactElement | null {
  switch (block.kind) {
    case "message":
      return <ChatMessage key={block.id} block={block} running={turnRunning} live={live} />;
    case "text":
      return (
        <MemoizedMarkdown
          key={block.id}
          text={block.text}
          streaming={!block.done && turnRunning && isLast}
          onOpenUrl={onOpenUrl}
          onDraftMarkdown={onDraftMarkdown}
        />
      );
    case "thinking":
      return <ThoughtRow key={block.id} block={block} running={turnRunning} />;
    case "routing":
      return (
        <MemoizedRoutingRow
          key={block.id}
          block={block}
          background={block.status === "running" && !turnRunning}
          target={block.id === targetBlockId}
        />
      );
  }
}

/** One shared `.tools mono` panel for a run of adjacent tools/notice blocks — a "tools" block
 * contributes its rows via `ToolBlockRows`, a "notice" block words itself via `NoticeRow`;
 * neither carries a panel of its own (Blocks.tsx). */
function renderPanel(item: PanelItem, running: boolean): ReactElement {
  return (
    <div className="tools mono" key={item.id}>
      {item.blocks.map((block) =>
        block.kind === "tools" ? (
          <MemoizedToolBlockRows key={block.id} block={block} running={running} />
        ) : (
          <NoticeRow key={block.id} block={block} />
        ),
      )}
    </div>
  );
}

export interface ReplyProps {
  turn: Turn;
  onOpenUrl: (url: string) => void;
  /** Set only on the turn `jumpTo.turnId` names (Conversation's render loop below) — passed to
   * `renderBlock` so the one routing block it names, if any, renders with `target={true}`. */
  targetBlockId?: string | undefined;
  onDraftMarkdown?: ((content: string) => void) | undefined;
  /** Draws the handover blocks; must keep one identity, as this component is memoized. */
  renderHandovers?: RenderHandovers | undefined;
  asker?: AgentProvider | undefined;
  /** Beside the assistant's name: which agent wrote this, in a chat of more than one. */
  named?: boolean;
}

function EarlierConversation({
  context,
  why,
  userLabel,
  onOpenUrl,
}: {
  onOpenUrl: (url: string) => void;
  context: NonNullable<Turn["earlier"]>;
  /** Why the messages themselves are not here. */
  why: string;
  userLabel: string | undefined;
}) {
  const more = context.left_out;
  return (
    <details className="earlier-conversation" open>
      <summary>{t("chat.agent.earlier")}</summary>
      <p className="agent-switch-note">{why}</p>
      {more > 0 && (
        <p className="agent-switch-note">
          {more === 1
            ? t("chat.agent.earlier_more_one")
            : tf("chat.agent.earlier_more", { count: more })}
        </p>
      )}
      {context.messages.map((item, index) => (
        <div className="earlier-pair" key={String(index) + item.user.slice(0, 12)}>
          {item.user && (
            <div className="earlier-user">
              <span className="sr-only">{userLabel ?? DEFAULT_USER_LABEL} </span>
              {item.user}
            </div>
          )}
          {item.assistant && (
            <div className="earlier-answer">
              <span className="reply-name">{t(`chat.agent.${item.agent}`)}</span>
              <MemoizedMarkdown text={item.assistant} onOpenUrl={onOpenUrl} />
            </div>
          )}
        </div>
      ))}
    </details>
  );
}

const quotes = (turn: Turn | undefined): turn is Turn & Required<Pick<Turn, "earlier">> =>
  Boolean(turn?.earlier && (turn.earlier.messages.length || turn.earlier.left_out));

function ChangeLine({ change, modelName }: { change: AgentChange; modelName: ModelName }) {
  const from = agentLabel(change.from);
  const to = agentLabel(change.to);
  const model = change.model ? modelName(change.model, change.to) : "";
  return (
    <div className="agent-change">
      <span aria-hidden="true" className="agent-change-line">
        <AgentIcon agent={change.from} size={16} />
        <span>{from}</span>
        <span>→</span>
        <AgentIcon agent={change.to} size={16} />
        <span>{model ? `${to} · ${model}` : to}</span>
      </span>
      <span className="sr-only">
        {model
          ? tf("chat.agent.changed_model", { from, to, model })
          : tf("chat.agent.changed", { from, to })}
      </span>
    </div>
  );
}

type ModelName = (model: string, agent: AgentChange["to"]) => string;

/** What stands where one agent took over from another. In place of a part that cannot be read
 * stands what the next agent was told of it, which its first message keeps. */
function PartBreak({
  start,
  turn,
  modelName,
  userLabel,
  onOpenUrl,
}: {
  start: PartStart;
  turn?: Turn;
  modelName: ModelName;
  userLabel: string | undefined;
  onOpenUrl: (url: string) => void;
}) {
  const gone = <p className="agent-switch-note">{t("chat.agent.gone")}</p>;
  return (
    <>
      {start.lost.map((change, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: parts never change their order.
        <Fragment key={index}>
          {change ? <ChangeLine change={change} modelName={modelName} /> : null}
          {index === start.lost.length - 1 && quotes(turn) ? (
            <EarlierConversation
              context={turn.earlier}
              why={tf("chat.agent.earlier_gone", { agent: agentLabel(start.change.to) })}
              userLabel={userLabel}
              onOpenUrl={onOpenUrl}
            />
          ) : (
            gone
          )}
        </Fragment>
      ))}
      <ChangeLine change={start.change} modelName={modelName} />
      {start.cut ? gone : null}
    </>
  );
}

/** Memoized on the turn, which is what stops a delta from re-rendering the whole transcript: the
 * reducer replaces only the turn a frame touched (`replaceTurn` slices and writes one index), so
 * every other turn on screen comes back as the same object and bails out here — its markdown,
 * its tool rows and its thoughts are never reconciled again. `onOpenUrl` is stable (see
 * MemoizedMarkdown above), so nothing else defeats it.
 *
 * Deliberately NOT on the `.turn` wrapper below: that one takes callbacks App makes anew at every
 * render, so a memo there would never bail out. `UserTurn` has its own. */
export const Reply = memo(function Reply({
  turn,
  onOpenUrl,
  targetBlockId,
  onDraftMarkdown,
  renderHandovers = handoversAsText,
  asker = "claude",
  named = false,
}: ReplyProps): ReactElement {
  const identity = useIdentity();
  const unresolved = identity.unresolved ?? false;
  const profile = unresolved ? null : identity.profile;
  const running = turn.status === "running";
  const lastIndex = turn.blocks.length - 1;
  const items = groupBlocks(replyBlocks(turn));
  return (
    <div className={running ? "reply reply-has-activity" : "reply"}>
      <Face size={36} presence={running} />
      <div className="reply-body">
        <div className="reply-name-row">
          {unresolved ? null : <span className="reply-name">{identity.assistantName}</span>}
          {named ? (
            <span className="reply-agent">
              <AgentIcon agent={asker} size={14} />
              <span>{agentLabel(asker)}</span>
            </span>
          ) : null}
          {profile && !profile.botProfileId ? (
            <>
              <span className="chip">{`r${profile.revision}`}</span>
              <span className="chip">Profile</span>
            </>
          ) : null}
        </div>
        <PartSessionContext.Provider value={turn.part?.sessionId ?? null}>
          {items.map((item) => {
            if (item.kind === "panel") return renderPanel(item, running);
            if (item.kind === "handovers")
              return <Fragment key={item.id}>{renderHandovers(item.blocks, turn, asker)}</Fragment>;
            return renderBlock(
              item.block,
              item.index === lastIndex,
              running,
              onOpenUrl,
              targetBlockId,
              turn.status === "success" ? onDraftMarkdown : undefined,
              !turn.history,
            );
          })}
        </PartSessionContext.Provider>
        {turn.status === "cancelled" ? <div className="reply-cancelled">Stopped</div> : null}
      </div>
    </div>
  );
});

/** Auto-follow keeps the live edge in view until the user deliberately scrolls away from it. */
const FOLLOW_THRESHOLD_PX = 80;

/** How long a column must sit still after a wheel toward the top before the wheel counts as having
 * moved nothing. A smooth wheel or a touchpad reaches the main thread's scrollTop a frame or more
 * after the wheel event, so the next frame alone is too soon to tell. */
const WHEEL_SETTLE_MS = 150;

/** Within this of the top, the user is asking for what came before. */
const OLDER_THRESHOLD_PX = 120;

/** The scroll box's own size, to tell its re-layout from the user's scroll. */
function boxOf(host: HTMLElement): string {
  return `${host.clientWidth}x${host.clientHeight}`;
}

/** The element that actually scrolls: Shell wraps this column in `.conversation-scroll`
 * (`.conversation-list` itself is a `flex:1` child of the auto-height `.message-column`,
 * which never becomes a scroll box). Falls back to the column when no such ancestor exists,
 * which is how the acceptance test renders it — standalone, driving `.conversation-list`'s
 * own scroll metrics directly. */
function scrollHostOf(list: HTMLDivElement): HTMLElement {
  // `[data-scroll-host]` is the launcher panel's own marker (LauncherChat.tsx's
  // `.dloop-chat-messages`): the panel has no `.conversation-scroll` three-layer wrapper
  // (Shell.css, Shell.tsx), so it names itself the scroll host directly rather than taking on
  // that class's own CSS and Composer.tsx's `.composer-slot`-keyed sizing, neither of which the
  // panel's layout uses.
  return list.closest<HTMLElement>(".conversation-scroll, [data-scroll-host]") ?? list;
}

/** Where the user was reading. `top` alone goes wrong when the content above re-lays out (a
 * remount shows its Markdown plain until the worker answers), so the first visible turn and its
 * offset from the scroll box's top are kept too, and win when that turn is rendered. */
export interface SavedScroll {
  top: number;
  following: boolean;
  turnId?: string;
  offset?: number;
}

/** Jumps already made. The caller keeps its jump object, so a column drawn again keeps its own
 * saved position. */
const appliedJumps = new WeakSet<object>();

function turnNode(list: HTMLDivElement, turnId: string): HTMLElement | undefined {
  return Array.from(list.querySelectorAll<HTMLElement>("[data-turn-id]")).find(
    (element) => element.dataset.turnId === turnId,
  );
}

/** The one `[data-routing-id]` element inside `turn` naming `blockId` — a block-level jump's own
 * target, scoped to the turn `turnNode` already found, so a stale id from another turn has
 * nothing there to match. */
function routingNode(turn: HTMLElement, blockId: string): HTMLElement | undefined {
  return Array.from(turn.querySelectorAll<HTMLElement>("[data-routing-id]")).find(
    (element) => element.dataset.routingId === blockId,
  );
}

function firstVisibleTurn(
  list: HTMLDivElement,
  host: HTMLElement,
): { turnId: string; offset: number } | undefined {
  // Reads every turn above the first visible one on each scroll; switch to a binary search over
  // the turns' tops if a very long transcript ever makes that show in a profile.
  const hostTop = host.getBoundingClientRect().top;
  for (const element of list.querySelectorAll<HTMLElement>("[data-turn-id]")) {
    const rect = element.getBoundingClientRect();
    const turnId = element.dataset.turnId;
    if (turnId !== undefined && rect.bottom > hostTop) {
      return { turnId, offset: rect.top - hostTop };
    }
  }
  return undefined;
}

function savedScroll(list: HTMLDivElement, host: HTMLElement, following: boolean): SavedScroll {
  return { top: host.scrollTop, following, ...firstVisibleTurn(list, host) };
}

/** What the aria-live region says when a turn it watched finish lands on each status. "cancelled"
 * uses the exact sentence `.reply-cancelled` already shows (above) — one event, one wording,
 * rather than the visual and the spoken channel describing the same thing two different ways. */
const TURN_DONE_ANNOUNCEMENT: Readonly<Record<TurnStatus, string>> = {
  success: "Reply finished",
  cancelled: "Stopped",
  error: "Reply failed",
};

/** How long a completion sentence stays in the region before it goes quiet again — long enough
 * to be read, short enough that a screen-reader user browsing the transcript later never finds a
 * stale "just finished" sitting at the top, hours after it stopped being true. */
const ANNOUNCEMENT_SETTLE_MS = 4000;

/** A failed or cancelled live turn can be retried, once the caller wires `onRetryTurn` in — a
 * history turn never qualifies (the reducer forces it to "success" anyway, since a transcript
 * page keeps no live status), and neither does a turn with no user message to put back. */
function canRetry(turn: Turn, onRetryTurn: ((turn: Turn) => void) | undefined): boolean {
  return (
    Boolean(onRetryTurn) &&
    !turn.history &&
    !turn.user?.fromAgent &&
    !turn.user?.sentFrom &&
    (turn.status === "error" || turn.status === "cancelled") &&
    Boolean(turn.user)
  );
}

interface TurnMenuProps {
  turn: Turn;
  selected: boolean;
  // The explicit `undefined`s are what let Conversation forward its own optional props unchanged
  // under `exactOptionalPropertyTypes` (see UserTurnProps's `userLabel` above for the same rule).
  onSelectTurn?: ((turnId: string, selected: boolean) => void) | undefined;
  onQuoteTurn?: ((turn: Turn) => void) | undefined;
  onBranchTurn?: ((turn: Turn) => void) | undefined;
  onReusePrompt?: ((turn: Turn) => void) | undefined;
}

// App supplies inline callbacks. Keep the menus of earlier turns out of each
// streaming render, but let an open menu call the latest committed handler.
function useMenuAction<Args extends unknown[]>(action: ((...args: Args) => void) | undefined) {
  const current = useRef(action);
  useLayoutEffect(() => {
    current.current = action;
  }, [action]);
  const invoke = useCallback((...args: Args) => current.current?.(...args), []);
  return action ? invoke : undefined;
}

/** The "More actions" (⋯) menu for a finished turn: Quote into draft, New chat with this
 * turn, Edit in a new chat (only once the turn carries a user message) and the Select-for-export
 * toggle — each item only once its own callback is wired, same as the separate buttons and
 * checkbox this replaces. Controlled and click-guarded the way `LeftRail/OrganizedSessionMenu.tsx`'s
 * own "⋯" trigger is: Radix opens a trigger on pointerdown, which a plain `click` (jsdom's
 * `fireEvent.click` included) never synthesizes, so the trigger's own `onClick` bridges that for
 * anything that only ever fires a `click`. */
const TurnMenu = memo(function TurnMenu({
  turn,
  selected,
  onSelectTurn,
  onQuoteTurn,
  onBranchTurn,
  onReusePrompt,
}: TurnMenuProps): ReactElement {
  const [open, setOpen] = useState(false);
  const pointerClick = useRef(false);

  return (
    <Dropdown.Root open={open} onOpenChange={setOpen} modal={false}>
      <Dropdown.Trigger
        aria-label="More actions"
        title="More actions"
        onPointerDown={(event) => {
          pointerClick.current = true;
          event.stopPropagation();
        }}
        onKeyDown={(event) => {
          pointerClick.current = false;
          event.stopPropagation();
        }}
        onClick={(event) => {
          event.stopPropagation();
          // Radix already toggled on pointerdown; its trailing click must not reopen it.
          if (!pointerClick.current && !open) setOpen(true);
          pointerClick.current = false;
        }}
      >
        ⋯
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content className="turn-menu menu-panel" align="end" sideOffset={6}>
          {onQuoteTurn ? (
            <Dropdown.Item className="mi" onSelect={() => onQuoteTurn(turn)}>
              Quote into draft
            </Dropdown.Item>
          ) : null}
          {onBranchTurn ? (
            <Dropdown.Item className="mi" onSelect={() => onBranchTurn(turn)}>
              New chat with this turn
            </Dropdown.Item>
          ) : null}
          {turn.user && !turn.user.fromAgent && !turn.user.sentFrom && onReusePrompt ? (
            <Dropdown.Item className="mi" onSelect={() => onReusePrompt(turn)}>
              Edit in a new chat
            </Dropdown.Item>
          ) : null}
          {onSelectTurn ? (
            <Dropdown.CheckboxItem
              className="mi"
              checked={selected}
              onCheckedChange={(checked) => onSelectTurn(turn.id, checked === true)}
            >
              Select for export
              <Dropdown.ItemIndicator className="turn-menu-check" aria-hidden="true">
                <Icon name="check" size={12} />
              </Dropdown.ItemIndicator>
            </Dropdown.CheckboxItem>
          ) : null}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
});

const asIs: ModelName = (model) => model;

/** Names a turn by its session also in the newest part, so that its row stays when the chat goes on
 * with another agent and this part becomes an earlier one. */
const rowKey = (view: SessionView, turn: Turn): string =>
  turn.part ? turn.id : `${view.sessionId}:${turn.id}`;

export interface ConversationProps {
  /** Scrolls to and focuses one turn; `request` bumps to repeat an identical jump. With
   * `blockId` naming a routing block inside that turn, the jump moves to that one row instead
   * of the turn. */
  jumpTo?: { turnId: string; request: number; blockId?: string } | undefined;
  /** Grows with each message this window sent in the chat: the column goes to its end, where the
   * message appears. Other growth never moves a reader who scrolled away. */
  sent?: number | undefined;
  /** Loads the newest saved turns again, after a search hit left them out (`view.historyGap`). */
  onReturnToLatest?: (() => void) | undefined;
  selectedTurns?: ReadonlySet<string>;
  /** Selection mode: each finished turn shows its checkbox. */
  selecting?: boolean;
  onSelectTurn?: (turnId: string, selected: boolean) => void;
  onQuoteTurn?: (turn: Turn) => void;
  onBranchTurn?: (turn: Turn) => void;
  onReusePrompt?: (turn: Turn) => void;
  /** Opens the retry review (RetryReview.tsx) for a failed or cancelled live turn. Optional; App.tsx
   * wires this to Retry… in the turn's own `.turn-actions` row, beside the turn's "More actions"
   * menu (TurnMenu, above). */
  onRetryTurn?: (turn: Turn) => void;
  /** Extra actions for a finished turn, drawn in its `.turn-actions` row just before the turn's
   * "More actions" menu (TurnMenu, above). */
  renderTurnActions?: (turn: Turn) => ReactNode;
  /** Draws a reply's handovers with their buttons; without it they read as text. */
  renderHandovers?: RenderHandovers;
  initialScroll?: SavedScroll | undefined;
  onRememberScroll?: (value: SavedScroll) => void;
  tabPanel?: boolean;
  view: SessionView;
  nowMs: number;
  onOpenUrl: (url: string) => void;
  /** Asks for the page before the oldest turn on screen. Called when the user scrolls to the
   * top and the view says there is one — and after every commit that leaves the column too
   * short to scroll at all, since then they never could; viki.ts refuses a second request while
   * one is in flight, so this needs no throttle of its own. */
  onLoadOlder?: () => void;
  /** Set for a chat of more than one agent, whose earlier parts `view.turns` holds too. */
  chat?: Pick<ChatTurns, "starts" | "tail"> | undefined;
  /** The change of agent that the message on its way makes. */
  changing?: AgentChange | undefined;
  /** Whether this session belongs to such a chat is still being asked. */
  asking?: boolean;
  modelName?: ModelName;
  /** Passed straight to every UserTurn; "You" when the shell has no display name. */
  userLabel?: string;
  /** Passed to every UserTurn so a sent excerpt shows as a citation; see UserTurnProps. */
  excerptApi?: ExcerptApi;
  workspaceId?: string;
  onOpenVault?: (ref: string, start: number) => void;
  onDraftMarkdown?: (content: string) => void;
  /** A message on its way that the chat does not hold yet (state/outgoing.ts). */
  outgoing?: { text: string; images: number } | undefined;
}

export function Conversation({
  jumpTo,
  sent,
  onReturnToLatest,
  selectedTurns,
  selecting = false,
  onSelectTurn: onSelectTurnProp,
  onQuoteTurn: onQuoteTurnProp,
  onBranchTurn: onBranchTurnProp,
  onReusePrompt: onReusePromptProp,
  onRetryTurn,
  renderTurnActions,
  renderHandovers,
  initialScroll,
  onRememberScroll,
  tabPanel,
  view,
  nowMs,
  onOpenUrl,
  onLoadOlder,
  chat,
  changing,
  asking = false,
  modelName = asIs,
  userLabel,
  excerptApi,
  workspaceId,
  onOpenVault: onOpenVaultProp,
  onDraftMarkdown,
  outgoing,
}: ConversationProps): ReactElement {
  const onOpenVault = useMenuAction(onOpenVaultProp);
  const onQuoteTurn = useMenuAction(onQuoteTurnProp);
  const onSelectTurn = useMenuAction(onSelectTurnProp);
  const onBranchTurn = useMenuAction(onBranchTurnProp);
  const onReusePrompt = useMenuAction(onReusePromptProp);
  const listRef = useRef<HTMLDivElement>(null);
  const followingRef = useRef(initialScroll?.following ?? true);
  // The pill needs a render when following changes; the ref alone cannot cause one. Both exist
  // because the layout effect below must read the value synchronously, before paint, and state
  // read there would be a render behind.
  const [following, setFollowing] = useState(initialScroll?.following ?? true);
  const initialScrollRef = useRef(initialScroll);
  const rememberScrollRef = useRef(onRememberScroll);
  rememberScrollRef.current = onRememberScroll;

  // Turn-completion aria-live. Seeded empty — never from
  // `view.turns` at mount — so a turn already over on this component's very first render (a
  // reload, a resumed transcript) can never read as "was running a moment ago".
  const previousStatusesRef = useRef<Map<string, Turn["status"]>>(new Map());
  // `n` gives every announcement its own DOM identity (the `key` below), so the second turn in a
  // session to finish the same way as the first — success-after-success is the ordinary case —
  // still replaces the live region's content instead of writing the byte-identical string over
  // itself: React's setState bails out on an unchanged primitive (see App.tsx's `draft` effect
  // for the same rule), and even without that, an unchanged text node is not a mutation a screen
  // reader has anything to notice.
  const [announcement, setAnnouncement] = useState({ text: "", n: 0 });
  const announcementTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Unmounting mid-timer (the session is closed, or another is opened) must not fire a setState
  // on a gone component.
  useEffect(() => () => clearTimeout(announcementTimerRef.current), []);

  // No dependency array, like the auto-follow layout effect below: it must compare every
  // render's statuses against the last render it saw, including the render `setAnnouncement`
  // itself causes — which is also why it converges rather than looping (that second pass finds
  // every status already equal to what it just recorded, so `next` comes back empty and nothing
  // schedules another update).
  useEffect(() => {
    let next = "";
    for (const turn of view.turns) {
      const was = previousStatusesRef.current.get(turn.id);
      // A steered turn flips running -> success without ever finishing on its own (it folded
      // into the next one instead, sessionReducer.ts's user.message case), so that flip is not
      // news — the turn it opened gets the real announcement when that one finishes.
      if (was === "running" && turn.status !== "running" && !turn.steered) {
        next = TURN_DONE_ANNOUNCEMENT[turn.status];
      }
      previousStatusesRef.current.set(turn.id, turn.status);
    }
    if (next) {
      clearTimeout(announcementTimerRef.current);
      setAnnouncement((prev) => ({ text: next, n: prev.n + 1 }));
      // Cleared a beat later so the sentence never sits permanently at the top of the
      // conversation's accessibility tree, minutes after it stopped being true.
      announcementTimerRef.current = setTimeout(() => {
        setAnnouncement((prev) => ({ ...prev, text: "" }));
      }, ANNOUNCEMENT_SETTLE_MS);
    }
  });

  // How far the top of the content is from the bottom of the scroll box, kept current on every
  // scroll. A history page arrives at the TOP, so without restoring against it the user would
  // be thrown forward by exactly the height of what they just asked for.
  const anchorRef = useRef(0);
  // The last scroll position everyone agreed on: what the follow effect below wrote, or what a
  // `scroll` event reported. The effect compares against it to tell the two things that can move
  // the column apart — content arriving under a followed column leaves scrollTop exactly where it
  // was, while the user's own gesture does not. See the effect for why that matters.
  const followedTopRef = useRef(0);
  // The scroll box's own size when the follow effect or the resize observer below last looked. A
  // position change while the box has a new size is the re-layout's, not the user's: narrowing
  // the window lays the column out once with the rails still docked (a pane a hundred pixels
  // wide, the column three times taller), and the browser's scroll anchoring then keeps whatever
  // line sat at the old position in view — a third of the way up the transcript.
  const boxRef = useRef<string | undefined>(undefined);
  // What stands at the very top: a change of agent can come up above a turn already there.
  const [firstTurn] = view.turns;
  const firstStart = firstTurn && chat?.starts.get(firstTurn.id);
  const firstKey =
    firstTurn && `${rowKey(view, firstTurn)} ${firstStart ? firstStart.lost.length + 1 : 0}`;
  const previousFirstRef = useRef(firstKey);
  const askedCursorRef = useRef(view.historyCursor);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const host = scrollHostOf(list);
    const saved = initialScrollRef.current;
    if (saved) {
      host.scrollTop = saved.top;
      const turn = saved.turnId === undefined ? undefined : turnNode(list, saved.turnId);
      if (turn && saved.offset !== undefined) {
        host.scrollTop +=
          turn.getBoundingClientRect().top - host.getBoundingClientRect().top - saved.offset;
      }
    }
    followedTopRef.current = host.scrollTop;
    anchorRef.current = host.scrollHeight - host.scrollTop;
    return () => {
      rememberScrollRef.current?.(savedScroll(list, host, followingRef.current));
    };
  }, []);

  function jumpToLatest(): void {
    const list = listRef.current;
    if (!list) return;
    const host = scrollHostOf(list);
    host.scrollTop = host.scrollHeight - host.clientHeight;
    followedTopRef.current = host.scrollTop;
    followingRef.current = true;
    setFollowing(true);
  }

  const sentRef = useRef(sent);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new send runs this.
  useLayoutEffect(() => {
    if (sent === undefined || sent === sentRef.current) return;
    sentRef.current = sent;
    jumpToLatest();
  }, [sent]);

  // Runs after every render (a new turn, a delta, a status change): jumps to the bottom only
  // while the user was already there, so a streaming reply never fights a manual scroll-up.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const host = scrollHostOf(list);
    const prepended = firstKey !== previousFirstRef.current;
    previousFirstRef.current = firstKey;
    const box = boxOf(host);
    const relaid = boxRef.current !== undefined && box !== boxRef.current;
    boxRef.current = box;
    const cursor = view.historyCursor;
    // The same for a page that brought no turn, only the next cursor (its turns are here
    // already): a reader at the top has no scroll left to make.
    const emptyPageAtTop =
      cursor !== askedCursorRef.current &&
      !prepended &&
      !followingRef.current &&
      host.scrollTop <= OLDER_THRESHOLD_PX;
    askedCursorRef.current = cursor;
    // A page (the first one included) that does not fill the box leaves nothing to scroll, so
    // the scroll listener below would never ask for what came before it. viki.ts refuses a
    // second in-flight request, so this only has to hold off while one is known to be out.
    if (
      typeof cursor === "string" &&
      !view.historyLoading &&
      (host.scrollHeight <= host.clientHeight || emptyPageAtTop)
    )
      askForOlder.current?.();
    if (followingRef.current) {
      // The user's scroll moves scrollTop the instant the input is processed, but the `scroll`
      // event that would clear `followingRef` is only dispatched at the next rendering step —
      // and a delta can commit in between (the app batches deltas into one commit every 16 ms,
      // and one is enough), so without this check the effect wins the race, yanks the column back
      // under their eyes, and the queued handler then measures the position WE just wrote and
      // re-affirms following.
      // Position is the honest signal and the only one every input device produces: content
      // arriving below never moves scrollTop, so a scrollTop that has gone UP the page since the
      // last agreed value is the user and nothing else. The edge test is the same one
      // `handleScroll` uses, so a nudge inside the threshold does not flicker the pill on and
      // then straight back off.
      const scrolledUp = host.scrollTop < followedTopRef.current - 1;
      const awayFromEdge =
        host.scrollHeight - host.scrollTop - host.clientHeight > FOLLOW_THRESHOLD_PX;
      if (!relaid && scrolledUp && awayFromEdge) {
        followingRef.current = false;
        setFollowing(false);
        return;
      }
      host.scrollTop = host.scrollHeight - host.clientHeight;
      // Read back rather than reused: the browser clamps the write to the real scroll range.
      followedTopRef.current = host.scrollTop;
      return;
    }
    // An older page landed above what the user is reading: put the same content back under
    // their eyes rather than leaving them wherever the new height happens to put them.
    if (prepended) host.scrollTop = host.scrollHeight - anchorRef.current;
    // Content streaming in below a column the user has scrolled away from grows scrollHeight
    // without a scroll event, so the anchor the listener keeps goes stale: a page landing after
    // that would put them further down by exactly what streamed in. Re-measured here, after every
    // commit, from the position the user actually holds.
    anchorRef.current = host.scrollHeight - host.scrollTop;
  });

  // Markdown formats late (a worker answer lands after its own commit) and says so with a bubbling
  // `markdownformat` event: the block re-lays out with no delta and no scroll event to re-anchor
  // it, exactly like the streamed content the layout effect above re-measures after every commit.
  // The scroll box changing its own size (the window, a rail, the message box) re-lays the whole
  // column out with no commit either, and the browser's scroll anchoring then leaves a followed
  // column wherever its anchor landed: thousands of pixels up after the window narrows. Only those
  // two re-pin, never the content's own size: a Thought row, a tool preview or `+N more` the user
  // opens at the live edge must stay where they pressed it. Growth above a reader who scrolled
  // away is left to the browser's own scroll anchoring.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const host = scrollHostOf(list);
    function pinIfFollowing(): void {
      if (followingRef.current) {
        host.scrollTop = host.scrollHeight - host.clientHeight;
        followedTopRef.current = host.scrollTop;
      }
      anchorRef.current = host.scrollHeight - host.scrollTop;
    }
    const resized =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            const box = boxOf(host);
            if (boxRef.current !== undefined && box !== boxRef.current) pinIfFollowing();
            boxRef.current = box;
          });
    resized?.observe(host);
    list.addEventListener("markdownformat", pinIfFollowing);
    return () => {
      list.removeEventListener("markdownformat", pinIfFollowing);
      resized?.disconnect();
    };
  }, []);

  // `scroll` does not bubble, and the scrolling element is an ancestor outside this component's
  // own JSX, so it needs its own listener rather than React's onScroll (which only ever sees
  // scrolls on the node it is attached to). The host is a stable ancestor for the component's
  // lifetime, so one listener covers every render.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const host = scrollHostOf(list);
    // An arrow, not a declaration: a hoisted function would lose the narrowing of `list`.
    const handleScroll = (): void => {
      const box = boxOf(host);
      // A box with a new size moved with its re-layout (see `boxRef`), not with the user: a
      // followed column goes back to its end, and nothing is decided from where it was put.
      const relaid = boxRef.current !== undefined && box !== boxRef.current;
      boxRef.current = box;
      if (relaid && followingRef.current) host.scrollTop = host.scrollHeight - host.clientHeight;
      const top = host.scrollTop;
      const distance = host.scrollHeight - top - host.clientHeight;
      // Direction decides, not the distance alone. A touchpad or a smooth wheel moves the column a
      // few pixels a frame, so a scroll-up spends its first frames inside the edge zone; reading
      // those as "still at the edge" let the next streamed delta pin the column back, and the
      // reader could not leave the bottom while a reply streamed. Up the page leaves the edge,
      // unless the browser only clamped a shrinking column to its new bottom; down into the zone,
      // or resting on the very bottom, follows it again; anything else keeps what was decided.
      let next = followingRef.current;
      if (!relaid && top < followedTopRef.current - 1 && distance > 1) next = false;
      else if (
        !relaid &&
        distance <= FOLLOW_THRESHOLD_PX &&
        (top > followedTopRef.current + 1 || distance <= 1)
      )
        next = true;
      followingRef.current = next;
      followedTopRef.current = top;
      anchorRef.current = host.scrollHeight - top;
      setFollowing(next);
      rememberScrollRef.current?.(savedScroll(list, host, next));
      if (top <= OLDER_THRESHOLD_PX) askForOlder.current?.();
    };
    // A wheel toward the top is dispatched BEFORE the scroll it causes, which makes it the one
    // signal that beats a delta's layout effect to the punch even on the first frame of a
    // gesture — the frame where a compositor-driven scroll may not have reached the main thread's
    // scrollTop yet, and so the only frame the position check above can still lose. Only the ref
    // is cleared: `handleScroll` decides the pill from the real position once the column moves.
    // A wheel that moves nothing (a chat that fits the box, a wheel over an inner scroller) fires
    // no `scroll` event at all, so following comes back once the column has sat still for
    // WHEEL_SETTLE_MS of frames (and is pinned to the edge, which a delta committed in between did
    // not do). Still is measured from the last position everyone agreed on, not from where the
    // column is when the wheel event arrives: a touchpad's scroll can land before its own event.
    // A column already at its top has nothing above to scroll to, so there the wheel leaves
    // following alone at once.
    let wheelFrame = 0;
    function handleWheel(event: WheelEvent): void {
      if (event.deltaY >= 0 || !followingRef.current || host.scrollTop <= 0) return;
      followingRef.current = false;
      const before = followedTopRef.current;
      let since: number | undefined;
      const settle = (now: number): void => {
        if (followingRef.current || Math.abs(host.scrollTop - before) > 1) return;
        since ??= now;
        if (now - since < WHEEL_SETTLE_MS) {
          wheelFrame = requestAnimationFrame(settle);
          return;
        }
        followingRef.current = true;
        setFollowing(true);
        host.scrollTop = host.scrollHeight - host.clientHeight;
        followedTopRef.current = host.scrollTop;
      };
      cancelAnimationFrame(wheelFrame);
      wheelFrame = requestAnimationFrame(settle);
    }
    host.addEventListener("scroll", handleScroll);
    host.addEventListener("wheel", handleWheel, { passive: true });
    return () => {
      host.removeEventListener("scroll", handleScroll);
      host.removeEventListener("wheel", handleWheel);
      cancelAnimationFrame(wheelFrame);
    };
  }, []);

  // The listener above is installed once, so the callback it calls has to be reachable through a
  // ref rather than captured: the prop changes identity on every render.
  const askForOlder = useRef<(() => void) | undefined>(undefined);
  askForOlder.current = onLoadOlder;

  // Scrolls to and focuses jumpTo's turn, or, with a blockId naming a routing block inside it,
  // that one row instead.
  useLayoutEffect(() => {
    if (!jumpTo || appliedJumps.has(jumpTo) || !listRef.current) return;
    const turn = turnNode(listRef.current, jumpTo.turnId);
    if (!turn) return;
    appliedJumps.add(jumpTo);
    const target =
      (jumpTo.blockId === undefined ? undefined : routingNode(turn, jumpTo.blockId)) ?? turn;
    const host = scrollHostOf(listRef.current);
    followingRef.current = false;
    setFollowing(false);
    host.scrollTop += target.getBoundingClientRect().top - host.getBoundingClientRect().top - 12;
    followedTopRef.current = host.scrollTop;
    anchorRef.current = host.scrollHeight - host.scrollTop;
    target.focus({ preventScroll: true });
  }, [jumpTo]);

  const ownAgent = viewAgent(view);
  const tail = chat?.tail ?? (changing ? { change: changing, lost: [], cut: false } : null);
  const breakProps = { modelName, userLabel, onOpenUrl };

  return (
    <div
      className="conversation-list"
      ref={listRef}
      {...(tabPanel
        ? {
            role: "tabpanel",
            id: `conversation-panel-${view.sessionId}`,
            "aria-labelledby": `session-tab-${view.sessionId}`,
          }
        : {})}
    >
      {/* Screen-reader-only (base.css's .sr-only clips it; it must stay in the accessibility
          tree, so never display:none). */}
      <div className="sr-only" role="status" aria-live="polite">
        <span key={announcement.n}>{announcement.text}</span>
      </div>
      {view.turns.map((turn, index) => {
        // An earlier part is another session: what acts on the chat's own is not offered there.
        const { part } = turn;
        const sessionId = part?.sessionId ?? view.sessionId;
        const agent = part?.provider ?? ownAgent;
        const start = chat?.starts.get(turn.id);
        const retryable = !part && canRetry(turn, onRetryTurn);
        // Whether the turn's "More actions" (⋯) menu has anything to hold — also what decides,
        // together with `retryable` and `renderTurnActions`, whether `.turn-actions` itself
        // renders at all.
        const menuOffered = Boolean(
          onQuoteTurn || (!part && (onSelectTurn || onBranchTurn || (turn.user && onReusePrompt))),
        );
        const extraActions = part ? undefined : renderTurnActions;
        const isJumpTarget = jumpTo?.turnId === turn.id;
        const targetBlockId = isJumpTarget ? jumpTo?.blockId : undefined;
        // A routing block in this turn matches targetBlockId only once RoutingRow's own
        // data-routing-id lookup (the layout effect below) would also find it, so this mirrors
        // that resolution without needing the DOM: the turn keeps its own search highlight
        // unless a row inside it is about to carry the highlight instead.
        const hasRoutingTarget = turn.blocks.some(
          (block) => block.kind === "routing" && block.id === targetBlockId,
        );
        return (
          <div
            className={`turn${isJumpTarget && !hasRoutingTarget ? " turn-search-target" : ""}`}
            key={rowKey(view, turn)}
            data-turn-id={turn.id}
            tabIndex={-1}
          >
            {start ? (
              <PartBreak start={start} turn={turn} {...breakProps} />
            ) : quotes(turn) && !asking ? (
              <EarlierConversation
                context={turn.earlier}
                why={tf("chat.agent.earlier_elsewhere", { agent: agentLabel(agent) })}
                userLabel={userLabel}
                onOpenUrl={onOpenUrl}
              />
            ) : null}
            {turn.user ? (
              <UserTurn
                user={turn.user}
                nowMs={nowMs}
                userLabel={userLabel}
                excerptApi={excerptApi}
                workspaceId={workspaceId}
                onOpenVault={onOpenVault}
              />
            ) : turn.returned ? (
              (renderHandovers ?? handoversAsText)(returnedWait(turn), turn, agent)
            ) : null}
            {turn.blocks.length > 0 ? (
              <Reply
                turn={turn}
                onOpenUrl={onOpenUrl}
                targetBlockId={targetBlockId}
                onDraftMarkdown={onDraftMarkdown}
                renderHandovers={renderHandovers}
                asker={agent}
                named={chat !== undefined}
              />
            ) : turn.status === "cancelled" ? (
              <div className="reply-cancelled">Stopped</div>
            ) : null}
            <SourcesStrip
              turn={turn}
              sessionId={sessionId}
              notes={CHAT_CAPABILITIES[agent].notes}
            />
            {turn.status !== "running" && (menuOffered || retryable || extraActions) ? (
              <div className="turn-actions">
                {selecting && onSelectTurn && !part ? (
                  <label className="turn-select">
                    <input
                      type="checkbox"
                      className="turn-select-box"
                      checked={selectedTurns?.has(turn.id) ?? false}
                      onChange={(event) => onSelectTurn(turn.id, event.target.checked)}
                    />
                    Select for export
                  </label>
                ) : null}
                {retryable ? (
                  <button type="button" onClick={() => onRetryTurn?.(turn)}>
                    Retry…
                  </button>
                ) : null}
                {extraActions?.(turn)}
                {menuOffered ? (
                  <TurnMenu
                    turn={turn}
                    selected={selectedTurns?.has(turn.id) ?? false}
                    onSelectTurn={part ? undefined : onSelectTurn}
                    onQuoteTurn={onQuoteTurn}
                    onBranchTurn={part ? undefined : onBranchTurn}
                    onReusePrompt={part ? undefined : onReusePrompt}
                  />
                ) : null}
              </div>
            ) : null}
            {view.historyGap && turn.history && !view.turns[index + 1]?.history ? (
              <p role="note">
                {`${t("shell.history_gap")} `}
                {onReturnToLatest ? (
                  <button
                    type="button"
                    className="btn txt sm"
                    onClick={() => {
                      jumpToLatest();
                      onReturnToLatest();
                    }}
                  >
                    {t("shell.return_to_latest")}
                  </button>
                ) : null}
              </p>
            ) : null}
          </div>
        );
      })}
      {tail ? <PartBreak start={tail} {...breakProps} /> : null}
      {/* A message its agent has not read yet, or gets only after this reply, shown here until its
          steer.ended arrives (sessionReducer.ts's steer.pending/steer.ended cases). App.tsx
          renders the card column as this component's own sibling, right after it, so DOM order
          alone keeps these rows above the cards with no card knowledge needed here. */}
      {(view.steers ?? []).map((steer) => (
        <div className="steer-waiting" key={steer.steer_id}>
          {steer.sent_from ? (
            <div className="turn-from-name">
              <AgentIcon agent={steer.sent_from.agent as AgentProvider} size={16} />
              <span>
                {writtenIn(steer.sent_from.agent as AgentProvider, steer.sent_from.title)}
              </span>
            </div>
          ) : null}
          <div className="steer-waiting-text">{steer.text}</div>
          {steer.images > 0 ? (
            <div className="steer-waiting-images">{`+${counted(steer.images, "image")}`}</div>
          ) : null}
          <div className="steer-waiting-caption">
            {tf(
              steer.held
                ? "chat.agent.waiting.held"
                : CHAT_CAPABILITIES[ownAgent].steersByTurn
                  ? "chat.agent.waiting.turn"
                  : "chat.agent.waiting.step",
              { agent: t(`chat.agent.short.${ownAgent}`) },
            )}
          </div>
        </div>
      ))}
      {outgoing ? (
        <div className="outgoing-turn">
          <div className="outgoing-text jp">{outgoing.text}</div>
          <div className="user-at">
            {outgoing.images > 0 ? `+${counted(outgoing.images, "image")} · Sending…` : "Sending…"}
          </div>
        </div>
      ) : null}
      {/* The jump-to-latest pill. Sticky rather than absolutely placed over the composer: the
          state that decides it (are we at the live edge) lives here, with the scroll listener,
          and lifting it out to App would need a second channel back down to scroll. Negative
          margin so it floats over the last rows instead of adding a gap under them — it is only
          ever on screen when the user has scrolled away from the bottom, which is when floating
          is exactly what it should do. */}
      {!following && view.turns.length > 0 ? (
        <button
          type="button"
          className="jump-pill jp"
          onClick={() => {
            jumpToLatest();
            // This button goes away: the focus stays in the column instead of dropping to the page.
            const last = view.turns.at(-1);
            if (last && listRef.current)
              turnNode(listRef.current, last.id)?.focus({ preventScroll: true });
          }}
        >
          ↓ Jump to latest
        </button>
      ) : null}
    </div>
  );
}
