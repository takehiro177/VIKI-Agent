import {
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { AssetsApi } from "../../clients/media/assetsApi";
import { t, tf } from "../../i18n/t";
import {
  type BotThreadStore,
  isSteerWaiting,
  MAX_THREAD_MEMBERS,
  type TeamThread,
  type ThreadMember,
  type ThreadSnapshot,
  threadDirective,
  threadOptions,
  threadReply,
  threadTurn,
} from "../../state/botThreads";
import { readHandoff } from "../../state/threadHandoff";
import { isStepLabel, latestNote, threadPost } from "../../state/threadPosts";
import type { SessionView, Turn } from "../../state/view";
import { IdentityContext, useIdentity } from "../Avatar/identity";
import type { ComposerActivity } from "../Composer/Composer";
import { MediaComposer } from "../Composer/MediaComposer";
import { Loading } from "../Loading/Loading";
import { BotFace } from "./BotFace";
import { BotRecipient, BotTag, BotThreadStrip, botMention } from "./BotThreadParts";
import { BotHuesContext, botHue } from "./botHues";
import "./BotThreadWorkspace.css";

/** A member's assigned hue, for the elements these parts colour directly (BotThreadParts' own
 * pieces resolve their hue themselves). Undefined, the `data-bot-hue` attribute is omitted. */
function useHueOf() {
  const { hues } = useContext(BotHuesContext);
  return (bot: Pick<ThreadMember, "profileId" | "identity" | "name"> | undefined) =>
    bot ? botHue(bot.profileId, bot.identity?.name ?? bot.name, hues) : undefined;
}

/** How far from the bottom the log may be and still count as followed. */
const FOLLOW_EDGE_PX = 48;

/** Scrolls the log to its bottom and returns where the browser put it (it clamps the write), which
 * the caller keeps as the position the last pin agreed on. */
function pinToBottom(node: HTMLElement): number {
  node.scrollTop = node.scrollHeight - node.clientHeight;
  return node.scrollTop;
}

/** One thread's log and everything that follows it up to the message box: the jump-to-latest
 * button, each member's open questions, the thread's notice and its source-history status. */
function ThreadLog({
  thread,
  front,
  sessions,
  onOpenSession,
  renderTurn,
  renderCards,
  activityOf,
  unloaded,
  error,
  unreadable,
  onReload,
}: {
  thread: TeamThread;
  /** The pane's message box is drawn, so a thread with no message can tell the owner to use it;
   * behind the front thread there is no box, and its line names the tab instead. */
  front: boolean;
  sessions: Readonly<Record<string, SessionView>>;
  onOpenSession(sessionId: string): void;
  renderTurn(turn: Turn, sessionId: string): ReactNode;
  renderCards(view: SessionView): ReactNode;
  activityOf(sessionId: string | null): ComposerActivity;
  /** Not front and its history never loaded: the store only reads the shown thread, so the saved
   * messages would draw as blank rows with "No reply received". One line stands in for the log. */
  unloaded: boolean;
  /** Why the vault's threads must be reloaded before this one can go on. */
  error: ThreadSnapshot["error"];
  /** How many of the vault's saved threads were left out as unreadable, in words. */
  unreadable: string | null;
  onReload(): void;
}) {
  const asksReload =
    !!error ||
    unreadable !== null ||
    thread.note === "bots.thread.saveError" ||
    thread.note === "bots.thread.sourceError" ||
    thread.sourceStatus === "unavailable";
  const hueOf = useHueOf();
  const log = useRef<HTMLOListElement | null>(null);
  const following = useRef(true);
  // The scroll position the last pin wrote, or the last scroll event reported. Content arriving
  // under a followed log, or the box changing size, leaves `scrollTop` exactly here; a reader's
  // gesture moves it up. Conversation keeps the same ref for the same race.
  const followedTop = useRef(0);
  const [behind, setBehind] = useState(false);
  const workingMember = thread.members.find((member) => member.key === thread.activeMember);
  const noMessages = thread.messages.length === 0;
  // A list drawn anew (the pane read "Select this tab to load its history." or the empty line a
  // moment ago) starts at its latest message like a different thread: `followedTop` outlives the
  // unmounted list, and the new one's `scrollTop` of 0 would read as a reader who scrolled up.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a different thread, or a list drawn anew, starts at its latest message
  useLayoutEffect(() => {
    following.current = true;
    followedTop.current = log.current?.scrollTop ?? 0;
    setBehind(false);
  }, [thread.id, unloaded, noMessages]);
  // After every render, not only a new message: a notice, a question card or the message box can
  // change the log's height with no change to its messages. A scrollTop that went up since the
  // last pin is the reader, whose scroll event is still queued: leave them where they are.
  useLayoutEffect(() => {
    const node = log.current;
    if (!node || !following.current) return;
    const scrolledUp = node.scrollTop < followedTop.current - 1;
    const awayFromEdge = node.scrollHeight - node.clientHeight - node.scrollTop >= FOLLOW_EDGE_PX;
    if (scrolledUp && awayFromEdge) {
      following.current = false;
      setBehind(true);
      return;
    }
    followedTop.current = pinToBottom(node);
  });
  // A resize with no render (the window, the message box growing) is followed too. jsdom has no
  // ResizeObserver, so the Markdown listener below must not depend on it.
  // A reply's Markdown formats late (a worker answers after the commit) and re-lays out taller with
  // no render here and no change to the list's own box, which is all the observer watches: the
  // block says so with a bubbling `markdownformat` event, the same one Conversation re-pins on.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list exists only while the log is drawn
  useEffect(() => {
    const node = log.current;
    if (!node) return;
    const onFormat = () => {
      if (following.current) followedTop.current = pinToBottom(node);
    };
    node.addEventListener("markdownformat", onFormat);
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            if (following.current) followedTop.current = pinToBottom(node);
          });
    observer?.observe(node);
    return () => {
      node.removeEventListener("markdownformat", onFormat);
      observer?.disconnect();
    };
  }, [unloaded, noMessages]);

  /** A finished turn's no-post or failed-reply line: face, name, then ` · ${message}`. */
  function pendingLine(member: ThreadMember | undefined, message: string): ReactNode {
    return (
      <p className="bot-thread-pending" data-bot-hue={hueOf(member)}>
        {member ? (
          <BotFace
            profileId={member.profileId}
            identity={member.identity}
            name={member.name}
            size={36}
            decorative
          />
        ) : null}
        <b className="bot-thread-pending-name">{member?.name ?? "Bot"}</b>
        {` · ${message}`}
      </p>
    );
  }

  /** The Bot side of a log entry once its turn exists: a running line with no `renderTurn` call,
   * or the finished reply, its failed/no-post fallback, and progress notes. */
  function botTurnBody(member: ThreadMember | undefined, turn: Turn, sessionId: string): ReactNode {
    if (turn.status === "running") {
      const label = activityOf(sessionId).label;
      const note = latestNote(turn);
      return (
        <p className="bot-thread-pending bot-thread-working" data-bot-hue={hueOf(member)}>
          {member ? (
            <BotFace
              profileId={member.profileId}
              identity={member.identity}
              name={member.name}
              size={36}
              decorative
              state="working"
            />
          ) : null}
          <b className="bot-thread-pending-name">{member?.name ?? "Bot"}</b>
          {` · ${isStepLabel(label) ? t("bots.thread.working") : label}`}
          {note ? <span className="bot-thread-note">{note}</span> : null}
        </p>
      );
    }
    const { post, notes } = threadPost(turn);
    const result = readHandoff(threadReply(turn));
    return (
      <>
        {post.blocks.length > 0 || turn.status === "cancelled" ? (
          <div className="bot-thread-reply" data-bot-hue={hueOf(member)}>
            {renderTurn(post, sessionId)}
          </div>
        ) : turn.status === "error" ? (
          pendingLine(member, t("bots.thread.replyFailed"))
        ) : result === null ? (
          pendingLine(member, t("bots.thread.noPost"))
        ) : null}
        {notes.length > 0 ? (
          <details className="bot-thread-notes">
            <summary>{tf("bots.thread.notes", { count: notes.length })}</summary>
            <ul>
              {notes.map((note) => (
                <li key={note.id}>{note.text}</li>
              ))}
            </ul>
          </details>
        ) : null}
      </>
    );
  }

  return (
    <>
      {unloaded ? (
        <p role="status">{t("bots.thread.paneUnloaded")}</p>
      ) : (
        <>
          {noMessages ? (
            <p className="bot-thread-empty">
              {t(front ? "bots.thread.empty" : "bots.thread.emptyBack")}
            </p>
          ) : (
            <ol
              className="bot-thread-log"
              aria-label={t("bots.thread.log")}
              ref={log}
              onScroll={(event) => {
                const node = event.currentTarget;
                const top = node.scrollTop;
                const distance = node.scrollHeight - node.clientHeight - top;
                const up = top < followedTop.current - 1;
                // Followed and not scrolled up: the box changed size under a reader at the bottom
                // (a notice below the log took height), so go back to the bottom.
                if (following.current && !up && distance >= FOLLOW_EDGE_PX) {
                  followedTop.current = pinToBottom(node);
                  return;
                }
                // Direction decides, as in Conversation: a touchpad or a smooth wheel moves the
                // log a few pixels a frame, and reading a scroll-up's first frames as "still at
                // the bottom" let the next update pin the reader back. Up the page leaves the
                // bottom, unless the browser only clamped a shorter log to its new bottom; down
                // into the edge, or resting on the bottom, follows again.
                let next = following.current;
                if (up && distance > 1) next = false;
                else if (
                  distance < FOLLOW_EDGE_PX &&
                  (top > followedTop.current + 1 || distance <= 1)
                )
                  next = true;
                following.current = next;
                followedTop.current = top;
                setBehind(!next);
              }}
            >
              {thread.messages.map((message) => {
                const member = thread.members.find((row) => row.key === message.memberKey);
                const turn = threadTurn(message, sessions);
                if (message.continuation && !turn) return null;
                const result = readHandoff(threadReply(turn));
                const target =
                  member?.key !== "verifier" && result?.next_gate === "review"
                    ? "verifier"
                    : threadDirective(threadReply(turn)).target;
                const targetMember = thread.members.find((row) => row.key === target);
                return (
                  <li
                    key={message.id}
                    className={member ? "bot-thread-entry" : "bot-thread-entry bot-thread-user"}
                  >
                    <div className="bot-thread-entry-meta">
                      <time dateTime={message.at}>
                        {new Date(message.at).toLocaleString("en-US", {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      </time>
                      {message.sessionId ? (
                        <button
                          type="button"
                          className="btn txt sm"
                          onClick={() => onOpenSession(message.sessionId as string)}
                        >
                          {t("bots.thread.openChat")}
                        </button>
                      ) : null}
                    </div>
                    {message.memberKey !== null && message.sessionId ? (
                      turn ? (
                        botTurnBody(member, turn, message.sessionId)
                      ) : (
                        <p className="bot-thread-pending" data-bot-hue={hueOf(member)}>
                          {member ? (
                            <BotFace
                              profileId={member.profileId}
                              identity={member.identity}
                              name={member.name}
                              size={36}
                              decorative
                            />
                          ) : null}
                          <b className="bot-thread-pending-name">{member?.name ?? "Bot"}</b>
                          {` · ${t(thread.phase === "running" && thread.activeMember === member?.key ? "bots.thread.preparing" : "bots.thread.noReply")}`}
                        </p>
                      )
                    ) : (
                      <p className="bot-thread-user-text">{message.text}</p>
                    )}
                    {message.steer && isSteerWaiting(message, sessions) ? (
                      <p className="bot-thread-steer-wait">
                        {tf("bots.thread.steerWaiting", { name: workingMember?.name ?? "Bot" })}
                      </p>
                    ) : null}
                    {turn?.status === "success" && target ? (
                      <p className="bot-thread-handoff">
                        {t("bots.thread.handoff")}
                        {" · "}
                        {member ? <BotTag bot={member} /> : "Bot"}
                        {" → "}
                        {targetMember ? <BotTag bot={targetMember} /> : target}
                      </p>
                    ) : null}
                    {turn?.status === "success" && result ? (
                      <details className="bot-thread-result">
                        <summary>{`${result.verdict ? `${result.verdict} · ` : ""}${result.progress}`}</summary>
                        <dl>
                          <dt>{t("bots.thread.objective")}</dt>
                          <dd>{result.objective}</dd>
                          {(
                            ["artifacts", "decisions", "questions", "criteria", "evidence"] as const
                          ).map((field) =>
                            result[field].length ? (
                              <div key={field}>
                                <dt>{t(`bots.thread.${field}`)}</dt>
                                <dd>
                                  <ul>
                                    {[...new Set(result[field])].map((item) => (
                                      <li key={item}>{item}</li>
                                    ))}
                                  </ul>
                                </dd>
                              </div>
                            ) : null,
                          )}
                        </dl>
                      </details>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          )}
          {behind ? (
            <button
              type="button"
              className="btn alt sm"
              onClick={() => {
                following.current = true;
                setBehind(false);
                if (log.current) followedTop.current = pinToBottom(log.current);
              }}
            >
              {t("bots.thread.latest")}
            </button>
          ) : null}
          {thread.members.map((member) => {
            const view = member.sessionId ? sessions[member.sessionId] : undefined;
            return view?.cards.length ? (
              <section
                key={member.key}
                className="bot-thread-questions"
                aria-label={`${member.name} · ${t("bots.thread.needsYou")}`}
              >
                <h3>
                  <BotTag bot={member} /> · {t("bots.thread.needsYou")}
                </h3>
                {renderCards(view)}
              </section>
            ) : null;
          })}
        </>
      )}
      {thread.note ? (
        <p className="bot-thread-notice" role="status">
          {t(thread.note)}
        </p>
      ) : null}
      {thread.leftNote ? (
        <p className="bot-thread-notice" role="status">
          {thread.leftNote}
        </p>
      ) : null}
      {error ? <p role="alert">{t(error)}</p> : null}
      {unreadable ? <p role="status">{unreadable}</p> : null}
      {thread.sourceStatus === "loading" ? (
        unloaded || error ? null : (
          <Loading>{t("bots.thread.loadingSources")}</Loading>
        )
      ) : thread.sourceStatus === "unavailable" && thread.note !== "bots.thread.sourceError" ? (
        <p role="status">{t("bots.thread.sourceError")}</p>
      ) : null}
      {asksReload ? (
        <button type="button" className="btn alt sm" onClick={onReload}>
          {t("bots.thread.reload")}
        </button>
      ) : null}
    </>
  );
}

/** One thread's message box: the @ recipient chooser, the Bot strip, Send, Steer and Stop, plus the two
 * lines that explain a box with no Bot or no send right. The picker's choice (`first`) lives with
 * the caller. */
function ThreadComposer({
  store,
  snapshot,
  thread,
  canStart,
  canSend,
  sendBlockedReason,
  sessions,
  assets,
  activityOf,
  first,
  choices,
  onFirst,
}: {
  store: BotThreadStore;
  snapshot: ThreadSnapshot;
  thread: TeamThread;
  canStart: boolean;
  canSend: boolean;
  sendBlockedReason: string;
  sessions: Readonly<Record<string, SessionView>>;
  assets?: AssetsApi | undefined;
  activityOf(sessionId: string | null): ComposerActivity;
  first: string;
  choices: readonly ThreadMember[] | undefined;
  onFirst(key: string): void;
}) {
  const identity = useIdentity();
  const hueOf = useHueOf();
  const enabled = thread.members.filter((member) => member.enabled);
  const running = snapshot.busy;
  const text = thread.draft;
  const sourceReady = !thread.sourceStatus || thread.sourceStatus === "ready";
  const firstKey = enabled.find((member) => member.key === first)?.key ?? enabled[0]?.key ?? "";
  const threadRunning = thread.phase === "running" && running;
  const workingMember = thread.members.find((member) => member.key === thread.activeMember);
  const available =
    choices && canStart && !snapshot.loading && !snapshot.error
      ? threadOptions(thread, choices).filter(
          (option) =>
            option.enabled ||
            (enabled.length < MAX_THREAD_MEMBERS && !!(option.bot || option.seat)),
        )
      : enabled;
  const addressOf = (draft: string) => {
    const parsed = botMention(draft, available);
    // An explicit pick can distinguish two members with the same display name.
    const picked = first && available.find((member) => member.key === first);
    if (
      picked &&
      parsed.incomplete &&
      draft.startsWith(`@${picked.name}\n`) &&
      /(?:^|\s)@/u.test(parsed.rest)
    ) {
      const body = draft.slice(picked.name.length + 2);
      return { target: picked, body, rest: body, matches: [], incomplete: false };
    }
    return parsed;
  };
  const mention = addressOf(text);
  const missingRecipient = !mention.target && first !== "" && first !== firstKey;
  const needsSelection =
    missingRecipient || mention.incomplete || mention.target?.enabled === false;
  const to =
    enabled.find((member) => member.key === (mention.target?.key ?? firstKey)) ?? enabled[0];
  const menuId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<"auto" | "open" | "closed">("auto");
  const [highlight, setHighlight] = useState(0);
  const options =
    running || menu === "closed"
      ? []
      : menu === "open"
        ? available
        : mention.target && !mention.target.enabled
          ? [mention.target]
          : mention.matches;
  const index = highlight < options.length ? highlight : 0;
  const pick = (option: ThreadMember) => {
    if (!option.enabled) store.toggle(thread.id, option);
    onFirst(option.key);
    if (menu !== "open" || mention.target || mention.incomplete) {
      // A pane switch remounts the composer with the saved draft. Preserve the
      // address if another @name could become its recipient or reopen completion.
      // A line break keeps the first word out of longer, space-separated Bot names.
      const body = mention.rest;
      const addressed = /(?:^|\s)@/u.test(body) ? `@${option.name}\n${body}` : body;
      store.edit(thread.id, addressed);
    }
    setMenu("closed");
    wrap.current?.querySelector("textarea")?.focus();
  };
  const suggestions = options.length
    ? {
        id: menuId,
        activeId: `${menuId}-${index}`,
        onKey(key: string) {
          if (key === "Escape") setMenu("closed");
          else if (key === "ArrowDown" || key === "ArrowUp")
            setHighlight(
              (index + (key === "ArrowDown" ? 1 : -1) + options.length) % options.length,
            );
          else if ((key === "Tab" || key === "Enter") && options[index]) pick(options[index]);
          else return false;
          return true;
        },
        menu: (
          <div className="bot-mentions" role="listbox" aria-label="Mention a Bot" id={menuId}>
            {options.map((bot, i) => (
              <button
                type="button"
                tabIndex={-1}
                key={bot.key}
                id={`${menuId}-${i}`}
                role="option"
                aria-selected={i === index}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(bot)}
              >
                <BotTag bot={bot} />
                {!bot.enabled ? <span className="bot-mention-add">Add to thread</span> : null}
              </button>
            ))}
          </div>
        ),
      }
    : undefined;
  const activeOption = suggestions?.activeId;
  useLayoutEffect(() => {
    if (activeOption) document.getElementById(activeOption)?.scrollIntoView?.({ block: "nearest" });
  }, [activeOption]);
  const speaker = (threadRunning ? workingMember : undefined) ?? to;
  const activity: ComposerActivity = threadRunning
    ? workingMember?.sessionId
      ? activityOf(workingMember.sessionId)
      : { state: "active", label: t("bots.thread.preparing") }
    : activityOf(null);
  const needsYouKeys = new Set(
    thread.members
      .filter((member) => member.sessionId && sessions[member.sessionId]?.cards.length)
      .map((member) => member.key),
  );
  // The box caps typing; text a refused steer gave back can join newer text past it.
  const tooLong = mention.body.length > 8000;
  /** The Send button's old disabled list, `running` (another thread busy) included: this is only
   * read while `!threadRunning`, where a global `running` can only mean another thread. */
  function sendDisabled(current: TeamThread): boolean {
    return (
      running ||
      snapshot.loading ||
      !!snapshot.error ||
      !canStart ||
      !canSend ||
      !sourceReady ||
      needsSelection ||
      !mention.body.trim() ||
      tooLong ||
      !enabled.length ||
      current.messages.length >= 200
    );
  }
  /** Why Send is blocked, for the cases the UI does not already explain with its own status line. */
  function sendBlocked(current: TeamThread): string | undefined {
    if (!canSend) return sendBlockedReason;
    if (!enabled.length) return t("bots.thread.noBots");
    if (running) return t("bots.thread.otherRunning");
    if (current.messages.length >= 200) return t("bots.thread.capacity");
    if (needsSelection) return "Choose a Bot with @.";
    if (!mention.body.trim()) return t("bots.thread.needsText");
    if (tooLong) return t("bots.thread.tooLong");
    return undefined;
  }
  /** Why Steer is blocked; `submitDisabled` while running is simply whether this has an answer. */
  function steerBlocked(current: TeamThread): string | undefined {
    if (!store.steerable(current.id)) return t("bots.thread.steerWait");
    if ((current.attachments ?? []).length) return t("bots.thread.steerFiles");
    if (current.messages.length > 198) return t("bots.thread.capacity");
    if (current.draft.length > 8000) return t("bots.thread.tooLong");
    return undefined;
  }

  return (
    <>
      {/* Keyed like App's chat composer: dictation and other in-box state stay with one
          thread's draft. */}
      <div key={thread.id} ref={wrap} className="bot-thread-composer" data-bot-hue={hueOf(speaker)}>
        <IdentityContext.Provider
          value={{ ...identity, assistantName: speaker?.name ?? "", unresolved: false }}
        >
          <MediaComposer
            api={assets}
            destinationAgent={
              (to && store.agentOf?.(to)) ||
              (to?.sessionId && sessions[to.sessionId]?.provider) ||
              "claude"
            }
            attachments={thread.attachments ?? []}
            onAttachments={(attachments) => store.attach(thread.id, attachments)}
            onLeftBehind={(note) => store.leftBehind(thread.id, note)}
            destinationLabel={to?.name ?? ""}
            editorKey={thread.id}
            value={thread.draft}
            onEdit={(value) => {
              setMenu("auto");
              setHighlight(0);
              store.edit(thread.id, value);
            }}
            label={t("bots.thread.prompt")}
            sendLabel={t("bots.thread.send")}
            placeholder={tf("bots.thread.talkTo", { name: speaker?.name ?? "" })}
            maxLength={8000}
            running={threadRunning}
            activity={activity}
            activityLead={
              <BotThreadStrip
                bots={enabled}
                lit={threadRunning ? thread.activeMember : null}
                needsYou={needsYouKeys}
              />
            }
            suggestions={suggestions}
            recipient={
              speaker ? (
                <BotRecipient
                  bot={speaker}
                  disabled={running}
                  onPick={() => {
                    setMenu(suggestions ? "closed" : "open");
                    setHighlight(0);
                    wrap.current?.querySelector("textarea")?.focus();
                  }}
                />
              ) : null
            }
            submitDisabled={
              threadRunning ? steerBlocked(thread) !== undefined : sendDisabled(thread)
            }
            blockedReason={threadRunning ? steerBlocked(thread) : sendBlocked(thread)}
            onSend={(value) => {
              if (threadRunning) void store.steer(thread.id, value);
              else {
                const address = addressOf(value);
                if (
                  missingRecipient ||
                  address.incomplete ||
                  address.target?.enabled === false ||
                  !address.body.trim()
                )
                  return Promise.resolve(false);
                void store.send(
                  thread.id,
                  address.body,
                  address.target?.key ?? firstKey,
                  thread.attachments ?? [],
                  value,
                );
              }
              return Promise.resolve(true);
            }}
            onStop={() => store.stop()}
            steer
          />
        </IdentityContext.Provider>
      </div>
      {!enabled.length ? <p role="status">{t("bots.thread.noBots")}</p> : null}
      {!canSend ? <p role="status">{sendBlockedReason}</p> : null}
    </>
  );
}

/** The Bot picked for each thread's next message. The pane leaves the page with its tab, and the
 * kept draft no longer names the Bot, so the pick is kept as long as the store is. */
const threadPicks = new WeakMap<BotThreadStore, Map<string, string>>();
function picksOf(store: BotThreadStore): Map<string, string> {
  const known = threadPicks.get(store) ?? new Map<string, string>();
  threadPicks.set(store, known);
  return known;
}

/** One shared thread as the body of a pane: the log always, and the message box only while `front`,
 * since the app shows (loads) just the front thread and a thread behind it can only draw what the
 * store already holds. It calls no `show`; the app decides which thread is shown. No heading and
 * no focus on mount: the tab strip already names it. */
export function BotThreadPane({
  threadId,
  front,
  onCloseTab,
  store,
  snapshot,
  workspaceId,
  choices,
  canStart,
  canSend,
  sendBlockedReason,
  sessions,
  onOpenSession,
  renderTurn,
  renderCards,
  assets,
  activityOf,
}: {
  threadId: string;
  front: boolean;
  onCloseTab(): void;
  store: BotThreadStore;
  snapshot: ThreadSnapshot;
  /** `undefined`: the app does not know the vault yet. `null`: no vault is open. */
  workspaceId: string | null | undefined;
  choices?: readonly ThreadMember[] | undefined;
  canStart: boolean;
  canSend: boolean;
  sendBlockedReason: string;
  sessions: Readonly<Record<string, SessionView>>;
  onOpenSession(sessionId: string): void;
  renderTurn(turn: Turn, sessionId: string): ReactNode;
  renderCards(view: SessionView): ReactNode;
  assets?: AssetsApi | undefined;
  activityOf(sessionId: string | null): ComposerActivity;
}) {
  const picks = picksOf(store);
  const [first, setPick] = useState(() => picks.get(threadId) ?? "");
  function setFirst(key: string): void {
    picks.set(threadId, key);
    setPick(key);
  }
  const loaded = workspaceId !== undefined && snapshot.loadedFor === workspaceId;
  const thread = snapshot.threads.find((row) => row.id === threadId);
  const reload = (
    <button type="button" className="btn alt sm" onClick={() => store.reload()}>
      {t("bots.thread.reload")}
    </button>
  );
  // A thread the window still holds stays drawn when a reload is needed, so its unsent text and
  // files can be copied first.
  const held = !!snapshot.error && !!thread && thread.workspaceId === workspaceId;
  // With no vault open no thread can be in it, and nothing will ever load.
  if (workspaceId === undefined || (workspaceId !== null && !loaded && !held)) {
    return (
      <section className="bot-thread-pane bot-thread-pane-state">
        {workspaceId !== undefined && snapshot.error ? (
          <>
            <p role="alert">{t(snapshot.error)}</p>
            {reload}
          </>
        ) : (
          <Loading>{t("bots.thread.paneLoading")}</Loading>
        )}
      </section>
    );
  }
  const left = loaded && workspaceId !== null ? (snapshot.unreadable ?? 0) : 0;
  const unreadable = left
    ? tf(left === 1 ? "bots.thread.unreadable_one" : "bots.thread.unreadable_other", {
        count: left,
      })
    : null;
  if (workspaceId === null || !thread || thread.workspaceId !== workspaceId) {
    return (
      <section className="bot-thread-pane bot-thread-pane-state">
        <p role="status">
          {t(snapshot.refused === threadId ? "bots.thread.capacity" : "bots.thread.paneMissing")}
        </p>
        {unreadable ? (
          <>
            <p role="status">{unreadable}</p>
            {reload}
          </>
        ) : null}
        <button type="button" className="btn alt sm" onClick={onCloseTab}>
          {t("bots.thread.closeTab")}
        </button>
      </section>
    );
  }
  return (
    <section
      className="bot-thread-pane"
      aria-label={`# ${thread.title.replace(/^#\s*/u, "") || t("bots.thread.untitled")}`}
      data-front={front ? "true" : undefined}
    >
      <ThreadLog
        thread={thread}
        front={front}
        sessions={sessions}
        onOpenSession={onOpenSession}
        renderTurn={renderTurn}
        renderCards={renderCards}
        activityOf={activityOf}
        unloaded={!front && thread.sourceStatus !== undefined && thread.sourceStatus !== "ready"}
        error={snapshot.error}
        unreadable={unreadable}
        onReload={() => store.reload()}
      />
      {front ? (
        <ThreadComposer
          store={store}
          snapshot={snapshot}
          thread={thread}
          canStart={canStart}
          canSend={canSend}
          sendBlockedReason={sendBlockedReason}
          sessions={sessions}
          assets={assets}
          activityOf={activityOf}
          first={first}
          choices={choices}
          onFirst={setFirst}
        />
      ) : null}
    </section>
  );
}
