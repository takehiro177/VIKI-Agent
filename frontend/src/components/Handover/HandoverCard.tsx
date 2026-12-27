/** One piece of work handed to another agent: who, what, how it goes. Pure: the caller holds the
 * data, the clock and what the buttons do. */
import {
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { t, tf } from "../../i18n/t";
import type { AgentProvider } from "../../protocol";
import { agentLabel } from "../../state/chatAgents";
import { Icon, type IconName } from "../Icon/Icon";
import { StateMark } from "../LeftRail/StateMark";
import { AgentPair } from "./AgentPair";
import { folderName, type HandoverState, handoverTime, STATE_WORD } from "./words";
import "./Handover.css";

export interface HandoverCardProps {
  from: AgentProvider;
  to: AgentProvider;
  title: string;
  /** "" when the agent chose none. */
  model: string;
  /** The one folder the work was given: named, and whole on hover. */
  folder?: string;
  state: HandoverState;
  /** The newest step, the first words of the result, or the reason. */
  line: string;
  startedAt: string | null;
  endedAt: string | null;
  nowMs: number;
  files?: { count: number; added: number; removed: number };
  /** A check: the other agent reads a copy. */
  review?: boolean;
  /** Files changed since the copy a check read; said once it has ended. */
  moved?: number;
  /** The request that waits for the user, whole and answerable. */
  request?: ReactNode;
  /** Unfolds: the task, the last steps, the whole result. */
  children?: ReactNode;
  onOpen?: () => void;
  onStop?: () => void;
  /** The result waits: send it to the asking chat now. */
  onGive?: () => void;
}

const MARK_ICON = {
  starting: "statusTodo",
  limit: "routines",
  stopped: "statusOther",
  interrupted: "statusUnread",
  refused: "close",
} as const satisfies Partial<Record<HandoverState, IconName>>;

export function HandoverMark({ state }: { state: HandoverState }): ReactElement {
  if (state === "working" || state === "needs" || state === "failed") {
    return <StateMark state={state} />;
  }
  if (state === "finished") return <StateMark state="done" word={STATE_WORD.finished} />;
  return (
    <span className="state-mark" data-state={state}>
      <Icon name={MARK_ICON[state]} size={14} />
      <span className="sr-only">{STATE_WORD[state]}</span>
    </span>
  );
}

/** States whose reason does not say by itself how the work ended. */
const NAMED_IN_LINE: ReadonlySet<HandoverState> = new Set([
  "failed",
  "stopped",
  "interrupted",
  "refused",
]);

export function HandoverCard({
  from,
  to,
  title,
  model,
  folder = "",
  state,
  line,
  startedAt,
  endedAt,
  nowMs,
  files,
  review,
  moved = 0,
  request,
  children,
  onOpen,
  onStop,
  onGive,
}: HandoverCardProps): ReactElement {
  const [open, setOpen] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const moreId = useId();
  const agent = agentLabel(to);
  const refused = state === "refused";
  const asking = state === "needs" && request !== undefined && request !== null;
  const stoppable = state === "starting" || state === "working" || state === "needs";
  const unfolds = !refused && children !== undefined && children !== null;
  const time = handoverTime(state, startedAt, endedAt, nowMs);
  const word = STATE_WORD[state];
  const named = line !== "" && NAMED_IN_LINE.has(state) && !line.startsWith(word);

  // Only a change is read out: a card drawn from history says nothing.
  const previous = useRef(state);
  useEffect(() => {
    const was = previous.current;
    previous.current = state;
    if (was === state || (was === "starting" && state === "working")) return;
    setAnnouncement(
      state === "needs"
        ? tf("handover.announce.needs", { title })
        : tf("handover.announce.state", { agent, title, state: STATE_WORD[state] }),
    );
  }, [state, agent, title]);

  // Stop leaves the card when the work ends, a request when it is answered. Focus that was on it
  // stays in the card.
  const card = useRef<HTMLElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const leftWithFocus = useRef(false);
  const trackFocus = useCallback((node: HTMLElement | null) => {
    if (!node) return;
    return () => {
      if (node.contains(document.activeElement)) leftWithFocus.current = true;
    };
  }, []);
  useLayoutEffect(() => {
    if (!leftWithFocus.current) return;
    leftWithFocus.current = false;
    (openButton.current ?? card.current)?.focus({ preventScroll: true });
  });

  const changed =
    moved > 0 && !stoppable && !refused
      ? tf(moved === 1 ? "handover.moved.one" : "handover.moved.many", { count: moved })
      : "";
  const names = (
    <>
      <span className="handover-title" title={title}>
        {title}
      </span>
      <span className="handover-who" title={folder || undefined}>
        {[agent, model, folderName(folder)].filter(Boolean).join(" · ")}
      </span>
      {review && !refused ? (
        <span className="handover-copy">{t("handover.reads_copy")}</span>
      ) : null}
    </>
  );

  return (
    // biome-ignore lint/a11y/useSemanticElements: not a form; a fieldset would be read as one
    <section
      className="handover"
      data-state={state}
      ref={card}
      tabIndex={-1}
      role="group"
      aria-label={tf("handover.card.label", { from: agentLabel(from), to: agent, title })}
    >
      <div className="handover-head">
        <AgentPair from={from} to={to} />
        {unfolds ? (
          <button
            type="button"
            className="handover-names handover-unfold"
            aria-expanded={open}
            aria-controls={open ? moreId : undefined}
            onClick={() => setOpen((current) => !current)}
          >
            {names}
            <Icon name="chevron" size={12} />
          </button>
        ) : (
          <div className="handover-names">{names}</div>
        )}
        <div className="handover-meta">
          {files ? (
            <span className="handover-files">
              {tf(files.count === 1 ? "handover.files.one" : "handover.files.many", {
                count: files.count,
              })}{" "}
              <span className="handover-added">{`+${files.added}`}</span>{" "}
              <span className="handover-removed">{`−${files.removed}`}</span>
            </span>
          ) : null}
          {time ? <span className="handover-time">{time}</span> : null}
          <HandoverMark state={state} />
        </div>
      </div>
      <div className="handover-body">
        {asking ? (
          // Keyed, so it leaves whole and `trackFocus` still finds the focus in it.
          <div key="request" className="handover-request" ref={trackFocus}>
            {request}
          </div>
        ) : (
          <div className="handover-line" title={line || undefined}>
            {changed ? <strong className="handover-moved">{`${changed} · `}</strong> : null}
            {named ? <strong>{`${word} · `}</strong> : null}
            {line || word}
          </div>
        )}
        {!refused && (onOpen || onGive || (onStop && stoppable)) ? (
          <div className="handover-buttons">
            {onOpen ? (
              <button
                type="button"
                ref={openButton}
                className="btn alt sm"
                aria-label={tf("handover.open.label", { title })}
                onClick={onOpen}
              >
                {t("handover.open")}
              </button>
            ) : null}
            {onGive ? (
              <button
                type="button"
                ref={trackFocus}
                className="btn alt sm"
                aria-label={tf("handover.give.label", { title })}
                onClick={onGive}
              >
                {t("handover.give")}
              </button>
            ) : null}
            {onStop && stoppable ? (
              <button
                type="button"
                ref={trackFocus}
                className="btn alt sm"
                aria-label={tf("handover.stop.label", { title })}
                onClick={onStop}
              >
                {t("handover.stop")}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {unfolds && open ? (
        <div className="handover-more" id={moreId}>
          {children}
        </div>
      ) : null}
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </span>
    </section>
  );
}
