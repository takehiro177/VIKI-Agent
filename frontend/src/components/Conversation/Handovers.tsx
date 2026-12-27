/** The handover blocks of a reply: cards with their buttons where the window can act on them
 * (`HandoverContext`), and the same as plain reading elsewhere. */
import {
  type ContextType,
  createContext,
  type MouseEvent,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { HandoverEntry } from "../../clients/conversations/handoversApi";
import { ArtifactContext } from "../../context/artifactContext";
import { t, tf } from "../../i18n/t";
import type { AgentProvider } from "../../protocol";
import { agentLabel, isChatAgent } from "../../state/chatAgents";
import {
  type ChildWork,
  cardFacts,
  childWork,
  type HandoversStore,
  handbackFacts,
  useChildLeases,
} from "../../state/handovers";
import type { AppStore } from "../../state/store";
import type { HandbackBlock, HandoverBlock, SessionView, Turn } from "../../state/view";
import type { Actions } from "../../state/viki";
import { HandbackLine } from "../Handover/HandbackLine";
import type { HandoverCardProps } from "../Handover/HandoverCard";
import { HandoverGroup } from "../Handover/HandoverGroup";
import { isRunning } from "../Handover/words";
import { ANSWER_SETTLE_MS } from "../RightRail/useAnswerHold";
import { Markdown } from "./Markdown";

export type RenderHandovers = (
  blocks: HandoverBlock[] | [HandbackBlock],
  turn: Turn,
  asker: AgentProvider,
) => ReactNode;

export interface HandoverServices {
  store: AppStore;
  observe: Actions["observeHistorySession"];
  records: HandoversStore;
  /** An open request of a chat, whole and answerable, as that chat draws it: the one `toolUseId`
   * names, else the oldest. Null when there is none. */
  request(sessionId: string, toolUseId?: string): ReactNode;
  open(parentId: string, childId: string): void;
  openUrl(url: string): void;
}

export const HandoverContext = createContext<{
  parentId: string;
  /** The chat with its earlier parts, when its agent changed. */
  chat?: SessionView;
  services: HandoverServices;
} | null>(null);

/** What the blocks of one chat's replies can reach. */
export function ReplyContexts(props: {
  artifacts: ContextType<typeof ArtifactContext>;
  handovers: ContextType<typeof HandoverContext>;
  children: ReactNode;
}) {
  return (
    <HandoverContext.Provider value={props.handovers}>
      <ArtifactContext.Provider value={props.artifacts}>{props.children}</ArtifactContext.Provider>
    </HandoverContext.Provider>
  );
}

function TextLine({ block, asker }: { block: HandoverBlock; asker: AgentProvider }) {
  return (
    <div className="handover-text">
      {tf("handover.card.label", {
        from: agentLabel(asker),
        to: isChatAgent(block.agent) ? agentLabel(block.agent) : block.agent,
        title: block.title,
      })}
    </div>
  );
}

/** Without the window's services: what the transcript itself says. */
export const handoversAsText: RenderHandovers = (blocks, turn, asker) => {
  const items: (HandoverCardProps & { id: string })[] = [];
  const lines: HandoverBlock[] = [];
  for (const block of blocks) {
    if (block.kind === "handback") return null;
    const facts = cardFacts(block, turn, undefined, undefined, undefined, undefined);
    if (facts.state === null || !isChatAgent(block.agent)) lines.push(block);
    else
      items.push({
        ...facts,
        state: facts.state,
        id: block.id,
        from: asker,
        to: block.agent,
        title: block.title,
        model: block.model,
        ...(block.review ? { review: true } : {}),
        ...(block.folder ? { folder: block.folder } : {}),
        nowMs: 0,
      });
  }
  return (
    <>
      {items.length > 0 ? <HandoverGroup items={items} /> : null}
      {lines.map((block) => (
        <TextLine key={block.id} block={block} asker={asker} />
      ))}
    </>
  );
};

/** A request can come up under a pointer on its way to Open or Stop, so a press that began in its
 * first moment is not for it. Only that moment: a first click in a pane that was not active, which
 * may move the card, still counts. Keyed by the request. */
function Request({ children }: { children: ReactNode }) {
  const [settled, setSettled] = useState(false);
  const early = useRef(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), ANSWER_SETTLE_MS);
    return () => clearTimeout(timer);
  }, []);
  function guard(event: MouseEvent): void {
    if (event.detail === 0) return; // the keyboard
    if (event.type === "mousedown") early.current = !settled;
    if (settled && !early.current) return;
    event.preventDefault();
    event.stopPropagation();
  }
  return (
    <div data-settling={settled ? undefined : ""} onMouseDownCapture={guard} onClickCapture={guard}>
      {children}
    </div>
  );
}

function useNow(running: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}

function Unfolded({
  work,
  moved,
  openUrl,
}: {
  work: ChildWork;
  moved: number;
  openUrl: (url: string) => void;
}) {
  return (
    <>
      {moved > 0 ? <p className="handover-heading">{t("handover.moved.note")}</p> : null}
      <div className="handover-heading">{t("handover.task")}</div>
      <div className="handover-task">{work.task}</div>
      {work.steps.length > 0 ? (
        <>
          <div className="handover-heading">{t("handover.steps")}</div>
          <ul className="handover-steps">
            {work.steps.map((step, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a window on an append-only list.
              <li key={index}>{step}</li>
            ))}
          </ul>
        </>
      ) : null}
      {work.result ? (
        <>
          <div className="handover-heading">{t("handover.answer")}</div>
          <Markdown text={work.result} streaming={false} onOpenUrl={openUrl} />
        </>
      ) : null}
    </>
  );
}

function Live({
  blocks,
  turn,
  asker,
  parentId,
  chat,
  services,
}: {
  blocks: HandoverBlock[] | [HandbackBlock];
  turn: Turn;
  asker: AgentProvider;
  parentId: string;
  chat?: SessionView;
  services: HandoverServices;
}) {
  const { store, records, observe } = services;
  const sessions = useSyncExternalStore(store.subscribe, () => store.getSnapshot().sessions);
  const entries: readonly HandoverEntry[] =
    useSyncExternalStore(records.subscribe, records.snapshot).get(parentId) ?? NONE;
  // Each Stop pressed here, by call, until the server has answered it.
  const [stops, setStops] = useState<ReadonlyMap<string, "sent" | "failed">>(() => new Map());
  const [gives, setGives] = useState<ReadonlyMap<string, "sent" | "failed">>(() => new Map());
  const parent = chat ?? sessions[parentId];
  const busy = parent?.turns.at(-1)?.status === "running";
  useEffect(() => {
    if (busy) setGives(new Map());
  }, [busy]);
  const entryOf = (block: HandoverBlock) => entries.find((item) => item.callId === block.id);
  const calls = blocks.flatMap((block) => (block.kind === "handover" ? [block] : []));
  const children = calls.flatMap((block) => entryOf(block)?.sessionId || block.childId || []);
  useChildLeases(observe, [...new Set(children)], sessions);

  const wait = blocks[0]?.kind === "handback" ? blocks[0] : null;
  const waited = wait && parent ? handbackFacts(wait, parent, entries, sessions) : ([] as never[]);
  const cards = calls.map((block) => {
    const entry = entryOf(block);
    const childId = entry?.sessionId || block.childId;
    const child: SessionView | undefined = sessions[childId];
    const work = child ? childWork(child, entries, block.id) : undefined;
    const facts = cardFacts(block, turn, parent, entry, child, work);
    return { block, entry, childId, child, work, facts };
  });
  const now = useNow(
    cards.some(({ facts }) => facts.state !== null && isRunning(facts.state)) ||
      waited.some((item) => isRunning(item.state)),
  );

  if (wait) {
    if (!wait.done && turn.status !== "running") return null;
    return (
      <HandbackLine
        asker={asker}
        done={wait.done}
        items={waited.flatMap(({ agent, ...item }) =>
          isChatAgent(agent) ? [{ ...item, agent }] : [],
        )}
      />
    );
  }

  const items: (HandoverCardProps & { id: string })[] = [];
  const lines: HandoverBlock[] = [];
  for (const { block, entry, childId, child, work, facts } of cards) {
    const agent = entry?.agent ?? block.agent;
    if (facts.state === null || !isChatAgent(agent)) {
      lines.push(block);
      continue;
    }
    const number = entry?.handover ?? block.handover;
    // While a Stop is out, the other chat closes and says nothing true about its state.
    const stop = stops.get(block.id);
    const give = gives.get(block.id);
    const state = stop === "sent" ? "working" : facts.state;
    // A follow-up's call names no role: the record says it.
    const review = entry?.review ?? block.review ?? false;
    const moved = entry?.moved ?? 0;
    // Before the other chat exists, what needs the user is the start itself.
    const request =
      state !== "needs"
        ? null
        : childId
          ? services.request(childId)
          : services.request(parentId, block.id);
    items.push({
      ...facts,
      state,
      line:
        stop && isRunning(state)
          ? t(`handover.stop_${stop}`)
          : entry?.held && give
            ? t(`handover.give_${give}`)
            : facts.line,
      id: block.id,
      from: asker,
      to: agent,
      title: block.title,
      model: block.model,
      nowMs: now,
      ...(review ? { review, moved } : {}),
      ...(block.folder ? { folder: block.folder } : {}),
      ...(work?.files && !review ? { files: work.files } : {}),
      ...(request
        ? {
            request: (
              <Request key={child?.cards[0]?.data.tool_use_id ?? block.id}>{request}</Request>
            ),
          }
        : {}),
      ...(work && (work.task || work.result || work.steps.length > 0)
        ? { children: <Unfolded work={work} moved={moved} openUrl={services.openUrl} /> }
        : {}),
      ...(childId ? { onOpen: () => services.open(parentId, childId) } : {}),
      ...(entry?.held && !busy && give !== "sent"
        ? {
            onGive: () => {
              setGives((current) => new Map(current).set(block.id, "sent"));
              records.give(parentId).then(
                () => setGives((current) => without(current, block.id)),
                () => setGives((current) => new Map(current).set(block.id, "failed")),
              );
            },
          }
        : {}),
      ...(number
        ? {
            onStop: () => {
              if (stop === "sent") return;
              setStops((current) => new Map(current).set(block.id, "sent"));
              records.stop(parentId, number).then(
                () => setStops((current) => without(current, block.id)),
                () => setStops((current) => new Map(current).set(block.id, "failed")),
              );
            },
          }
        : {}),
    });
  }
  return (
    <>
      {items.length > 0 ? <HandoverGroup items={items} /> : null}
      {lines.map((block) => (
        <TextLine key={block.id} block={block} asker={asker} />
      ))}
    </>
  );
}

const NONE: readonly HandoverEntry[] = [];
const without = <T,>(map: ReadonlyMap<string, T>, id: string) =>
  new Map([...map].filter(([key]) => key !== id));

function Connected(props: {
  blocks: HandoverBlock[] | [HandbackBlock];
  turn: Turn;
  asker: AgentProvider;
}) {
  const context = useContext(HandoverContext);
  if (!context) return handoversAsText(props.blocks, props.turn, props.asker);
  return <Live {...props} {...context} />;
}

/** The window's `renderHandovers`. */
export const renderLiveHandovers: RenderHandovers = (blocks, turn, asker) => (
  <Connected blocks={blocks} turn={turn} asker={asker} />
);
