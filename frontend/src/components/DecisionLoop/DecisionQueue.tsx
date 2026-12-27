/**
 * The Decision page's Waiting for you tab: a list of what waits and a pane for the entry shown.
 * A chat that asks is answered in the pane on its own cards; every other row opens its place; a
 * suggestion is the launcher's own card. An answer opens the next entry once the chat's requests
 * leave the rows. A row that leaves without an answer from here, while the focus is in its cards,
 * stays on screen and says so, so the keys and clicks under way do not land on another chat.
 */
import {
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ItemView } from "../../clients/decisionLoop/types";
import { t, tf } from "../../i18n/t";
import {
  type Covered,
  decidedFor,
  nextShown,
  type QueueKind,
  type QueueRow,
  queueIdeas,
  type ShownEntry,
} from "../../state/decisionQueue";
import type { LauncherItems, LauncherItemsStore, LauncherNotice } from "../../state/launcherItems";
import { howLong } from "../../state/shortAge";
import type { AnswerOutcome } from "../Cards/Cards";
import { useOverflowing } from "../Cards/DecisionText";
import { Markdown } from "../Conversation/Markdown";
import { Icon, type IconName } from "../Icon/Icon";
import { ItemCard } from "./ItemCard";
import { useOpenHold } from "./useOpenHold";
import "./DecisionQueue.css";

export interface DecisionQueueProps {
  rows: readonly QueueRow[];
  covered: Covered;
  launcher: LauncherItemsStore;
  /** Shown under the item whose button it was. */
  notice: LauncherNotice | null;
  /** The open cards of a chat, answerable. `onSend` is called as an answer is sent, with what
   * becomes of it. */
  cardsOf(sessionId: string, onSend: (answer: Promise<AnswerOutcome>) => void): ReactNode;
  messageOf(sessionId: string): string;
  onOpenUrl(url: string): void;
  nowMs: number;
  /** Each new number takes the focus to the pane; null takes none. */
  focusSerial: number | null;
}

const KIND: Record<QueueKind, { word: string; icon: IconName; open: string }> = {
  question: kind("question", "question", t("decision_queue.open.chat")),
  plan: kind("plan", "document", t("decision_queue.open.chat")),
  permission: kind("permission", "shield", t("decision_queue.open.chat")),
  stopped: kind("stopped", "statusBlocked", t("decision_queue.open.chat")),
  terminal: kind("terminal", "terminal", t("decision_queue.open.terminal")),
  thread: kind("thread", "threads", t("decision_queue.open.thread")),
  card: kind("card", "kanban", t("decision_queue.open.card")),
  proposal: kind("proposal", "shield", t("decision_queue.open.proposal")),
  routine: kind("routine", "routines", t("decision_queue.open.routine")),
};

function kind(name: QueueKind, icon: IconName, open: string) {
  return { word: t(`decision_queue.kind.${name}`), icon, open };
}

type Entry =
  | { key: string; line: string; row: QueueRow; item?: undefined }
  | { key: string; line: string; item: ItemView; row?: undefined };

const identityOf = (entry: Entry) => `${entry.key} ${entry.row?.asks?.requests.join(" ") ?? ""}`;

export function DecisionQueue(props: DecisionQueueProps): ReactElement {
  const { rows, covered, launcher, notice, nowMs, focusSerial } = props;
  const store = useSyncExternalStore(launcher.subscribe, launcher.get);
  const items = store?.items ?? null;
  const ideas = items ? queueIdeas(items, covered) : [];
  const entries: Entry[] = [
    ...rows.map((row) => ({ key: row.key, line: row.line, row })),
    ...ideas.map((item) => ({ key: `idea:${item.item_key}`, line: item.what, item })),
  ];
  const keys = entries.map((entry) => entry.key);

  const [last, setLast] = useState<ShownEntry | null>(null);
  const [gone, setGone] = useState<QueueRow | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  const cards = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const empty = useRef<HTMLParagraphElement>(null);
  // The entry on screen at the last commit, and the one an answer was sent for.
  const drawn = useRef<{ entry: Entry; identity: string } | null>(null);
  const sent = useRef("");
  // How the user last moved to another entry, until that entry is on screen.
  const moved = useRef<"key" | "click" | null>(null);
  // Tab reached the control in focus, so Enter is that control's own and not the page's.
  const tabbed = useRef(false);

  // The DOM still holds the last commit here, so it can tell what the user was on.
  const focused = document.activeElement;
  const on = root.current?.contains(focused) ? focused : null;

  if (gone) {
    if (keys.includes(gone.key)) setGone(null);
  } else {
    const was = drawn.current;
    const answeredElsewhere =
      last !== null &&
      !keys.includes(last.key) &&
      was?.entry.key === last.key &&
      was.entry.row !== undefined &&
      sent.current !== was.identity &&
      cards.current?.contains(on);
    if (answeredElsewhere) setGone(was?.entry.row ?? null);
    else {
      const next = nextShown(keys, last);
      if (next?.key !== last?.key || next?.at !== last?.at) setLast(next);
    }
  }
  const at = last ? keys.indexOf(last.key) : -1;
  const shown = gone ? undefined : entries[at >= 0 ? at : 0];
  // Where the next entry stands: a gone one's place has been taken already.
  const following = gone ? Math.min(last?.at ?? 0, entries.length - 1) : at + 1;
  const next = entries[following];

  const identity = shown ? identityOf(shown) : (gone?.key ?? "");
  const hold = useOpenHold(identity);
  const episodes = new Map(ideas.map((item) => [item.item_key, item.episode_id]));
  if (shown?.item) episodes.set(shown.item.item_key, shown.item.episode_id);
  useSeen(root, episodes, `${[...episodes].flat().join(" ")} ${shown?.item?.item_key}`, launcher);

  const message = shown?.row?.asks ? props.messageOf(shown.row.asks.sessionId) : "";

  function focusPane(): void {
    (heading.current ?? empty.current)?.focus();
  }

  useLayoutEffect(() => {
    const was = drawn.current;
    drawn.current = shown ? { entry: shown, identity } : null;
    const answered = was !== null && sent.current === was.identity && was.identity !== identity;
    // What the user was on left with its request or its entry.
    const lost = on !== null && !on.isConnected;
    const now = document.activeElement;
    // Never take the focus from somewhere else in the window.
    const ours = now === document.body || root.current?.contains(now);
    if (pane.current && was?.entry.key !== shown?.key) pane.current.scrollTop = 0;
    const { current } = moved;
    moved.current = null;
    if (current === "click") heading.current?.scrollIntoView?.({ block: "nearest" });
    if (current === "key")
      root.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: "nearest" });
    if (current === "key" || ((lost || answered) && ours)) focusPane();
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: each new serial is a new visit
  useEffect(() => {
    if (focusSerial !== null) focusPane();
  }, [focusSerial]);

  function choose(index: number, by: "key" | "click"): void {
    const entry = entries[index];
    if (!entry) return;
    sent.current = "";
    moved.current = by;
    setGone(null);
    setLast({ key: entry.key, at: index });
  }

  function onKeyDown(event: KeyboardEvent): void {
    const target = event.target as Element;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (target.closest('input, textarea, select, [contenteditable], [role="menu"]')) return;
    if (event.key === "j" || event.key === "k") {
      const down = event.key === "j";
      event.preventDefault();
      choose(down ? following : (gone ? (last?.at ?? 0) : at) - 1, "key");
      return;
    }
    if (!cards.current) return;
    if (/^[1-9]$/.test(event.key)) {
      if (!event.repeat) chooseOption(cards.current, target, Number(event.key));
      tabbed.current = false;
    } else if (event.key === "Enter") {
      if (tabbed.current && target.closest("button, a, summary")) return;
      const submit = submitButton(cards.current, target);
      if (!submit) return;
      if (!event.repeat) submit.click();
    } else return;
    event.preventDefault();
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: shortcuts for the controls inside
    <div
      className="dqueue"
      ref={root}
      onKeyDown={onKeyDown}
      onFocus={(event) => {
        tabbed.current = event.target.matches(":focus-visible");
        // Work on the cards after an answer nobody heard back about counts again, too.
        if (cards.current?.contains(event.target)) sent.current = "";
      }}
    >
      <List
        entries={entries}
        waiting={rows.length}
        ideas={ideas}
        store={store}
        current={shown?.key}
        nowMs={nowMs}
        emptyRef={empty}
        onChoose={(index) => choose(index, "click")}
      />
      {shown || gone ? (
        <div className="dqueue-pane" ref={pane} data-idea={shown?.item?.item_key}>
          <PaneHead row={gone ?? shown?.row} item={shown?.item} nowMs={nowMs} ref={heading} />
          {store?.error && items ? <p role="alert">{t("decision_queue.feedback_failed")}</p> : null}
          {gone ? <p>{t("decision_queue.gone")}</p> : null}
          {shown?.row?.asks ? (
            <>
              {message ? (
                <LastMessage key={shown.key} text={message} onOpenUrl={props.onOpenUrl} />
              ) : null}
              <div key={shown.row.asks.sessionId} ref={cards} {...hold}>
                {props.cardsOf(shown.row.asks.sessionId, (answer) => {
                  sent.current = identity;
                  // A refused answer did not end the request; whatever ends it later did.
                  answer.then(
                    (outcome) => {
                      if (outcome === "rejected" && sent.current === identity) sent.current = "";
                    },
                    () => {},
                  );
                })}
              </div>
              {shown.row.kind === "question" ? (
                <p className="dqueue-keys">{t("decision_queue.keys")}</p>
              ) : null}
            </>
          ) : shown?.row ? (
            <>
              <p className="dqueue-line">{shown.row.line}</p>
              {store && items ? (
                <Decided decided={decidedFor(shown.row, items)} act={store.act} />
              ) : null}
              <button type="button" className="btn go" onClick={shown.row.onOpen}>
                {KIND[shown.row.kind].open}
              </button>
            </>
          ) : null}
          {shown?.item && store ? (
            // Held like the cards: a suggestion's own button can start work.
            <div {...hold}>
              <ItemCard
                key={shown.item.item_key}
                item={shown.item}
                pending={store.pending}
                onAction={(action) => store.act(action, shown.item)}
                onFeedback={(value, reason) => store.feedback(shown.item, value, reason)}
              />
            </div>
          ) : null}
          {notice && notice.itemKey === shown?.item?.item_key ? (
            <p role="alert">{notice.text}</p>
          ) : null}
          {next ? (
            <button
              type="button"
              className="btn txt sm dqueue-next"
              title={next.line}
              onClick={() => choose(following, "key")}
            >
              {tf("decision_queue.next", { line: next.line })}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Clicks an option of the question the focus is in, else of the first one without a choice. */
function chooseOption(cards: Element, target: Element, number: number): void {
  const groups = [...cards.querySelectorAll(".card-group")].filter((group) =>
    group.querySelector(".card-option"),
  );
  const group =
    groups.find((each) => each.contains(target)) ??
    groups.find((each) => !each.querySelector('.card-option[aria-pressed="true"]'));
  group?.querySelectorAll<HTMLButtonElement>(".card-option")[number - 1]?.click();
}

/** Submit on the question card in focus, else on the first one. The card keeps it off until each
 * question has a choice. */
function submitButton(cards: Element, target: Element): HTMLButtonElement | null | undefined {
  const group = target.closest(".card-group") ?? cards.querySelector(".card-group");
  return group?.closest(".card")?.querySelector(":scope > .card-actions .btn.go");
}

interface ListProps {
  entries: readonly Entry[];
  /** How many of the entries wait; the rest are suggestions. */
  waiting: number;
  ideas: readonly ItemView[];
  store: LauncherItems | null;
  current: string | undefined;
  nowMs: number;
  emptyRef: React.Ref<HTMLParagraphElement>;
  onChoose(index: number): void;
}

function List({
  entries,
  waiting,
  ideas,
  store,
  current,
  nowMs,
  emptyRef,
  onChoose,
}: ListProps): ReactElement {
  const entryAt = (entry: Entry, index: number) => {
    const { row, item } = entry;
    const under = row
      ? [KIND[row.kind].word, row.caption, row.title].filter(Boolean).join(" · ")
      : `${t("decision_queue.idea")} · ${item.why}`;
    return (
      <li key={entry.key}>
        <button
          type="button"
          className="dqueue-entry"
          aria-current={entry.key === current ? "true" : undefined}
          data-idea={item?.item_key}
          onClick={() => onChoose(index)}
        >
          <Icon name={row ? KIND[row.kind].icon : "decision"} size={16} />
          <span className="dqueue-entry-line" title={entry.line}>
            {entry.line}
          </span>
          <span className="dqueue-entry-under" title={under}>
            {under}
          </span>
          <span className="dqueue-entry-age">{howLong(row?.since ?? item?.created_at, nowMs)}</span>
        </button>
      </li>
    );
  };
  return (
    <nav className="dqueue-list" aria-label={t("decision_queue.list")}>
      {waiting > 0 ? (
        <>
          <h2 className="dqueue-group">
            {t("decision_queue.group.work")} {waiting}
          </h2>
          <ul>{entries.slice(0, waiting).map(entryAt)}</ul>
        </>
      ) : (
        <>
          <p className="dqueue-empty" ref={emptyRef} tabIndex={-1}>
            {t("decision_queue.empty")}
          </p>
          <p className="dqueue-empty-hint">{t("decision_queue.empty_hint")}</p>
        </>
      )}
      {ideas.length > 0 ? (
        <>
          <h2 className="dqueue-group">
            {t("decision_queue.group.time")} {ideas.length}
          </h2>
          <ul>{entries.slice(waiting).map((entry, index) => entryAt(entry, waiting + index))}</ul>
        </>
      ) : store && !store.items && store.error ? (
        <div className="dqueue-failed">
          <span>{t("decision_queue.ideas_failed")}</span>
          <button type="button" className="btn alt sm" onClick={store.retry}>
            {t("decision_queue.retry")}
          </button>
        </div>
      ) : null}
    </nav>
  );
}

/** Reports each suggestion as seen, once per decision on it, when most of its entry or of its card
 * is on screen. `episodes` holds each item key's decision; `keys` changes with what there is to
 * watch. */
function useSeen(
  root: React.RefObject<HTMLElement | null>,
  episodes: ReadonlyMap<string, string>,
  keys: string,
  launcher: LauncherItemsStore,
): void {
  /** The decision last reported for each item key. */
  const reported = useRef(new Map<string, string>());
  // biome-ignore lint/correctness/useExhaustiveDependencies: changed keys are new elements to watch
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (changes) => {
        const fresh = new Set<string>();
        for (const { target, intersectionRatio } of changes) {
          const key = (target as HTMLElement).dataset.idea;
          const episode = key && episodes.get(key);
          if (episode && intersectionRatio >= 0.6 && reported.current.get(key) !== episode)
            fresh.add(key);
        }
        if (fresh.size === 0) return;
        for (const key of fresh) reported.current.set(key, episodes.get(key) ?? "");
        launcher.get()?.shown([...fresh]);
      },
      { threshold: 0.6 },
    );
    for (const each of root.current?.querySelectorAll("[data-idea]") ?? []) observer.observe(each);
    return () => observer.disconnect();
  }, [root, keys, launcher]);
}

function Decided({
  decided,
  act,
}: {
  decided: ReturnType<typeof decidedFor>;
  act: LauncherItems["act"];
}): ReactElement[] {
  return decided.map(({ item, note }) => (
    <p className="dqueue-decided" key={note.ref}>
      <Icon name="check" size={16} /> {t("decision_queue.decided")}{" "}
      <button
        type="button"
        className="btn txt sm"
        onClick={() => act({ ...note, type: "open_note", primary: false }, item)}
      >
        {note.ref?.replace(/^.*\//, "").replace(/\.md$/, "")}
      </button>
      <span className="dqueue-decided-why">{tf("decision_queue.why", { why: item.why })}</span>
    </p>
  ));
}

function PaneHead({
  row,
  item,
  nowMs,
  ref,
}: {
  row: QueueRow | undefined;
  item: ItemView | undefined;
  nowMs: number;
  ref: React.Ref<HTMLHeadingElement>;
}): ReactElement {
  const age = howLong(row?.since ?? item?.created_at, nowMs);
  const waited =
    age === null
      ? null
      : age === t("live_now.now")
        ? t("decision_queue.just_now")
        : tf("decision_queue.waiting", { age });
  const meta = row ? [KIND[row.kind].word, waited].filter(Boolean).join(" · ") : age;
  return (
    <header className="dqueue-head">
      <h2 ref={ref} tabIndex={-1}>
        {row ? row.title : t("decision_queue.idea")}
      </h2>
      <p className="dqueue-meta">{meta}</p>
      {row?.asks ? (
        <button type="button" className="btn alt sm" onClick={row.onOpen}>
          {t("decision_queue.open.chat")}
        </button>
      ) : null}
    </header>
  );
}

function LastMessage({ text, onOpenUrl }: { text: string; onOpenUrl(url: string): void }) {
  const box = useRef<HTMLDivElement>(null);
  const [all, setAll] = useState(false);
  const overflowing = useOverflowing(box);
  return (
    <div className="dqueue-message">
      <p className="dqueue-message-label">{t("decision_queue.message")}</p>
      <div
        ref={box}
        className="dqueue-message-box"
        data-all={all || undefined}
        data-more={(!all && overflowing) || undefined}
      >
        <Markdown text={text} onOpenUrl={onOpenUrl} />
      </div>
      {all || overflowing ? (
        <button type="button" className="btn txt sm" onClick={() => setAll(!all)}>
          {t(all ? "decision_queue.show_less" : "decision_queue.show_all")}
        </button>
      ) : null}
    </div>
  );
}
