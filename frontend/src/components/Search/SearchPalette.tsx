/**
 * Ctrl+K session search (src/accept/m3b/palette.accept.test.tsx pins the contract). The
 * visual follows the design's grammar (a centred panel on the shell's tokens).
 *
 * Rules — the IME contract first, same as the composer (see Composer.tsx's header), because
 * everyone who types through an IME depends on it:
 * - Every key handled below belongs to the IME, not us, whenever `event.nativeEvent.isComposing
 *   || event.keyCode === 229`: the Enter that only commits a Japanese conversion never opens a
 *   hit, the Escape that only cancels a candidate window never closes the palette, and the
 *   arrows that drive the candidate list never move our highlight.
 * - Renders nothing while `open` is false. When open: a `role="dialog"` panel (`.palette`,
 *   aria-label "Search sessions") with an `input` (focused on open, placeholder "Search
 *   sessions") and a `.palette-hits` list.
 * - Typing schedules search(q, requestId) after `debounceMs` (default 150) of quiet; the timer
 *   restarts on every keystroke. A blank q searches nothing and clears the hits. Every request
 *   carries a fresh `crypto.randomUUID()`, and a response is painted only when it answers that
 *   newest request and the input's current text still matches it — so a slow answer the user
 *   has typed past is dropped even if the same text has come back on screen since. The input
 *   carries `maxLength={256}`, the query cap the server refuses with 400.
 * - The server answers with an observation, not a bare list: a `superseded` result
 *   never scanned and is never painted; a typed `error` and a rejected request both clear the
 *   previous query's hits (so a stale row can't be walked with the arrows or opened with
 *   Enter) and show "search failed"; a `partial` result says how many sessions were searched
 *   rather than letting a budget read as "no matches". Every note's wording is in
 *   state/catalog.ts, which also mirrors catalog.py's short-query floor: a refusal and a
 *   genuine zero-result search are the same empty `hits` on the wire.
 * - Each hit is a `.hit` button (`data-session-id`): the title (`.hit-title.jp`), a `.chip.dim`
 *   role — "you" for "user", the assistant name for "assistant", none for "title" — the snippet
 *   (`.hit-snippet`), and timeLabel(at, nowMs) (`.hit-at`, mono) when `at` is non-empty.
 * - Open chats (optional `chats`, already in the order to show): with a blank query they are all
 *   listed in their own list labelled "Open chats" (`.hit.hit-chat`, `data-session-id`: state
 *   mark, title, line, how long) under a small heading per group, above terminals and search
 *   hits; typing filters them at once by title, case-insensitively. A session hit of role
 *   "title" for a listed chat is left out. While nothing was chosen and a chat is listed, the
 *   first chat is highlighted and Enter opens it; a chosen chat that leaves the list behaves as a
 *   chosen terminal does. Without the prop nothing changes.
 * - A handed-over chat's line, in either list, ends with "for" and the chat that asked
 *   (`askerOf`), and its hits have the name it has everywhere else (`titleOf`).
 * - ArrowDown / ArrowUp move the highlight (`.hit-active`, wrapping at the ends); Enter opens
 *   the highlighted hit, or the first before selection: onOpen(session_id) then
 *   onClose(). Clicking a hit does the same. These three keys are scoped to the input alone
 *   (a hit is a real, focusable `<button>` reachable by Tab inside the dialog; if Enter on a
 *   focused hit also ran this handler, it would race the button's own default activation and
 *   open the wrong session). Previous-query hits stay disabled until replaced.
 * - The whole modal dismisses two ways: Escape, on a window capture listener that lives only while the
 *   palette is open, and a mousedown directly on the dim `.palette-backdrop` — a click on the
 *   panel or its contents does not close it. Escape has to be the window's and not the panel's:
 *   a mousedown on the panel's own chrome (its padding, the note line, the list's gutter) lands
 *   on nothing focusable, so the browser blurs to document.body and a panel-scoped listener
 *   never sees the key again. That would leave a modal that swallows clicks and ignores Escape.
 * - Open terminals (optional `terminals` and `onOpenTerminal`): a non-blank query is matched
 *   locally and case-insensitively against each terminal's title, program and caption, and the
 *   hits fill their own list labelled "Terminals" (`.hit.hit-terminal`, `data-terminal-id`)
 *   above the session hits. The highlight walks chats, then terminals, then sessions. It follows
 *   the chosen chat or terminal through session replies and list changes. If it disappears,
 *   Enter waits for another selection or query. Otherwise Enter or a
 *   click calls onOpenTerminal(id) then onClose(). A terminal's title can come from the program
 *   it runs, so every terminal string is rendered as a text node only. Without the two props
 *   the palette is exactly the session search above.
 * - Timers are the window's (tests fake them); nothing sleeps.
 */
import {
  type ChangeEvent,
  Fragment,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { t, tf } from "../../i18n/t";
import type { AgentProvider, SearchHit, SearchResult } from "../../protocol";
import { observeSearch, SEARCH_FAILED, SEARCHING, searchNote } from "../../state/catalog";
import type { LiveNowGroup, LiveNowState } from "../../state/liveNow";
import { agentsWords } from "../../state/rowAgents";
import { timeLabel } from "../../state/rows";
import { howLong } from "../../state/shortAge";
import { AgentIcon } from "../AgentMark/AgentMark";
import { RowAgents } from "../AgentMark/RowAgents";
import { useIdentity } from "../Avatar/identity";
import { useModalFocus } from "../Dialog/useModalFocus";
import { StateMark } from "../LeftRail/StateMark";
import "./SearchPalette.css";

export interface SearchPaletteProps {
  open: boolean;
  search: (q: string, requestId: string) => Promise<SearchResult>;
  onOpen: (sessionId: string) => void;
  onClose: () => void;
  nowMs: number;
  debounceMs?: number;
  archived?: (sessionId: string) => boolean;
  terminals?: readonly PaletteTerminal[];
  onOpenTerminal?: (id: string) => void;
  /** The open chats, in the order to show. */
  chats?: readonly PaletteChat[];
  /** The name of the chat that handed this one its work, or null. */
  askerOf?: (sessionId: string) => string | null;
  /** The agents of a chat whose agent changed, the present one first. A hit of one agent shows
   * no logo. */
  agentsOf?: (sessionId: string) => readonly AgentProvider[];
  /** What a hit is called, given the search's own title for it. */
  titleOf?: (sessionId: string, title: string) => string;
}

export interface PaletteChat {
  id: string;
  title: string;
  group: LiveNowGroup;
  state: LiveNowState;
  line: string;
  /** When the chat entered its state, as an ISO time. */
  since?: string;
}

export interface PaletteTerminal {
  id: string;
  title: string;
  program: string;
  caption: string;
  /** The roster id of the program; with it the hit shows that agent's icon. */
  agent?: string;
}

function matchTerminals(
  terminals: readonly PaletteTerminal[],
  query: string,
): readonly PaletteTerminal[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [];
  return terminals.filter((x) =>
    [x.title, x.program, x.caption].some((text) => text.toLowerCase().includes(q)),
  );
}

function roleChip(role: SearchHit["role"], assistantName: string): string | null {
  if (role === "user") return "you";
  if (role === "assistant") return assistantName;
  return null;
}

/** A hit's second line. The words give way to the name of the chat that asked. */
function HitLine({ words, asker }: { words: string; asker: string | null }): ReactElement {
  if (!asker) return <span className="hit-snippet">{words}</span>;
  return (
    <span className="hit-snippet hit-handed">
      {words ? (
        <>
          <span className="hit-words">{words}</span>
          <span className="hit-sep"> · </span>
        </>
      ) : null}
      <span className="hit-for">{tf("handover.for", { chat: asker })}</span>
    </span>
  );
}

function HitAgents({ agents }: { agents: readonly AgentProvider[] }): ReactElement | null {
  const [now, ...before] = agents;
  if (!now || !before.length) return null;
  const words = agentsWords(agents);
  return (
    <span className="hit-agents" title={words}>
      <RowAgents now={<AgentIcon agent={now} size={14} />} before={before} />
      <span className="sr-only">{words}</span>
    </span>
  );
}

/** The complete-and-empty answer's note, as `searchNote` words it (state/catalog.ts). */
const NO_MATCHES = "no matches";

// Chats and terminals can move while a search is pending. A session can have several hits in one
// reply, so a chosen hit is the row itself.
type Highlight = { chatId: string } | { terminalId: string } | { hit: SearchHit };

export function SearchPalette({
  open,
  search,
  onOpen,
  onClose,
  nowMs,
  debounceMs = 150,
  archived,
  terminals,
  onOpenTerminal,
  chats,
  askerOf,
  agentsOf,
  titleOf,
}: SearchPaletteProps): ReactElement | null {
  const { assistantName } = useIdentity();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<readonly SearchHit[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<Highlight | null>(null);
  const [hitsCurrent, setHitsCurrent] = useState(false);
  const resultsId = useId();
  const statusId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The latest text the user typed: a response for anything else is stale and gets dropped.
  const latestQueryRef = useRef("");
  // The newest request's id. The text alone cannot tell a fresh answer from a slow one the
  // user typed past and back to (milk → mil → milk): both carry the current text.
  const latestRequestRef = useRef("");

  useModalFocus({
    active: open,
    dialogRef,
    initialFocusRef: inputRef,
    onDismiss: onClose,
  });

  useEffect(() => {
    return () => window.clearTimeout(timerRef.current);
  }, []);

  const needle = query.trim().toLowerCase();
  const chatHits = open ? (chats ?? []).filter((x) => x.title.toLowerCase().includes(needle)) : [];
  const termHits = open && terminals && onOpenTerminal ? matchTerminals(terminals, query) : [];
  // A listed chat's title hit would name it twice; its other hits say where the words are.
  const sessionHits = hits.filter(
    (hit) => hit.role !== "title" || !chatHits.some((chat) => chat.id === hit.session_id),
  );
  const sessionsFrom = chatHits.length + termHits.length;
  const activeIndex = indexOfHighlight();
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    dialogRef.current?.querySelector<HTMLElement>(".hit-active")?.scrollIntoView?.({
      block: "nearest",
      inline: "nearest",
      behavior: "instant",
    });
  }, [activeIndex, open]);

  if (!open) return null;

  const total = sessionsFrom + sessionHits.length;
  // The session search cannot know the chats and terminals matched: its "no matches" would sit
  // right above the row that did. Its other notes (searching, incomplete, failed) still say
  // something about the sessions, so they stay.
  const shownNote = note === NO_MATCHES && sessionsFrom > 0 ? null : note;
  const selectedTitle = (
    chatHits[activeIndex] ??
    termHits[activeIndex - chatHits.length] ??
    sessionHits[activeIndex - sessionsFrom]
  )?.title;
  const selection =
    selectedTitle !== undefined ? `Result ${activeIndex + 1} of ${total}: ${selectedTitle}` : "";
  const status = [
    shownNote,
    selection || (total > 0 ? `${total} results. Use Up and Down to select, Enter to open.` : ""),
  ]
    .filter(Boolean)
    .join(". ");

  /** True while `id` is still the request this palette is waiting for and its text is still
   * the text on screen. Both are needed: clearing the input issues no new request, so the id
   * alone would let the cleared query's answer repopulate the list. */
  function isCurrentRequest(q: string, id: string): boolean {
    return latestQueryRef.current === q && latestRequestRef.current === id;
  }

  function replaceHits(rows: readonly SearchHit[]): void {
    setHighlight((row) => (row && !("hit" in row) ? row : null));
    setHits(rows);
    setHitsCurrent(true);
  }

  function runSearch(q: string): void {
    const id = crypto.randomUUID();
    latestRequestRef.current = id;
    setNote(SEARCHING);
    search(q, id).then(
      (body) => {
        const result = observeSearch(body);
        if (!isCurrentRequest(q, id)) return;
        // The server echoes the id it answered, and "" when it attributed the request to none
        // An answer stamped with another request's id is not this one's.
        if (result.request_id !== "" && result.request_id !== id) return;
        // A superseded query never scanned. Painting its empty hits would wipe the list the
        // user is still waiting on and read as "no matches" for a search nobody ran — but the
        // pending claim has to go with it. This answer is the only one that will ever come
        // (another window's longer query took the gate, or the two GETs landed out of order),
        // so leaving "searching…" up would assert a request that no longer exists.
        if (result.state === "superseded") {
          setNote(null);
          return;
        }
        // A typed error has nothing to show, and the previous query's rows must not survive
        // it: otherwise they stay mounted under a note that answers a different query,
        // walkable with the arrows and openable with Enter.
        replaceHits(result.state === "error" ? [] : result.hits);
        setNote(searchNote(result, q));
      },
      () => {
        // A rejected request came back with no result at all, so there is nothing to observe.
        if (!isCurrentRequest(q, id)) return;
        replaceHits([]);
        setNote(SEARCH_FAILED);
      },
    );
  }

  function handleChange(event: ChangeEvent<HTMLInputElement>): void {
    const value = event.target.value;
    setQuery(value);
    latestQueryRef.current = value;
    latestRequestRef.current = "";
    setHighlight(null);
    setHitsCurrent(false);
    window.clearTimeout(timerRef.current);
    if (value.trim() === "") {
      setHits([]);
      setNote(null);
      return;
    }
    timerRef.current = window.setTimeout(() => runSearch(value), debounceMs);
  }

  function openChat(sessionId: string): void {
    onOpen(sessionId);
    onClose();
  }

  function openHit(sessionId: string): void {
    if (hitsCurrent) openChat(sessionId);
  }

  function openTerminal(id: string): void {
    onOpenTerminal?.(id);
    onClose();
  }

  // A mousedown directly on the dim backdrop (not on the panel or anything inside it) dismisses
  // the palette, matching the universal click-outside-a-modal gesture.
  function handleBackdropMouseDown(event: MouseEvent<HTMLDivElement>): void {
    if (event.target === event.currentTarget) onClose();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    // IME contract (same as the composer): a key event that is composing, or whose keyCode is
    // 229, belongs to the IME, not us — never treat it as Escape/Enter/arrows here.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    // Escape is handled at the window, not here: a mousedown on the panel's own chrome — its
    // padding, the note line, the list's gutter — hits no focusable element, so the browser
    // blurs to document.body and a keydown after that never reaches this subtree at all. The
    // user would be left with a modal that swallows clicks and ignores Escape.
    // ArrowUp/ArrowDown/Enter stay scoped to the input:
    // a hit is a real, focusable <button> (Tab reaches it inside the dialog), and if
    // Enter here also fired for a focused hit button, this handler would race the button's own
    // default activation — opening the highlighted or first hit
    // instead of the one the user actually has focused.
    if (event.target !== inputRef.current) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (total === 0) return;
      const next =
        event.key === "ArrowDown"
          ? (activeIndex + 1) % total
          : (activeIndex <= 0 ? total : activeIndex) - 1;
      setHighlight(highlightAt(next));
      return;
    }
    if (event.key === "Enter") {
      // A choice that disappeared must not redirect Enter to the first remaining result.
      const at = highlight === null ? 0 : activeIndex;
      if (at < 0) return;
      const chat = chatHits[at];
      const terminal = termHits[at - chatHits.length];
      const hit = sessionHits[at - sessionsFrom];
      if (chat) openChat(chat.id);
      else if (terminal) openTerminal(terminal.id);
      else if (hit) openHit(hit.session_id);
    }
  }

  /** Where the highlight stands now, -1 when nothing is highlighted. With nothing chosen the
   * first chat is. */
  function indexOfHighlight(): number {
    if (highlight === null) return chatHits.length > 0 ? 0 : -1;
    if ("chatId" in highlight) return chatHits.findIndex((row) => row.id === highlight.chatId);
    if ("terminalId" in highlight) {
      const at = termHits.findIndex((row) => row.id === highlight.terminalId);
      return at < 0 ? -1 : chatHits.length + at;
    }
    const at = sessionHits.indexOf(highlight.hit);
    return at < 0 ? -1 : sessionsFrom + at;
  }

  /** The row at `index` of the one walk through chats, terminals and session hits. */
  function highlightAt(index: number): Highlight | null {
    const chat = chatHits[index];
    if (chat) return { chatId: chat.id };
    const terminal = termHits[index - chatHits.length];
    if (terminal) return { terminalId: terminal.id };
    const hit = sessionHits[index - sessionsFrom];
    return hit ? { hit } : null;
  }

  return (
    // The backdrop is a dismiss-on-click-outside overlay, not a control — the actual dialog is
    // the "palette" panel below, which already carries role="dialog". It stays a static div.
    // biome-ignore lint/a11y/noStaticElementInteractions: see above
    <div className="palette-backdrop" onMouseDown={handleBackdropMouseDown}>
      <div
        ref={dialogRef}
        className="palette palette-sessions"
        role="dialog"
        aria-modal="true"
        aria-label="Search sessions"
        tabIndex={-1}
        onKeyDown={handleKeyDown}
      >
        <input
          ref={inputRef}
          className="palette-input"
          value={query}
          placeholder="Search sessions"
          aria-label="Search sessions"
          aria-controls={resultsId}
          aria-describedby={statusId}
          // catalog.py refuses a longer query with 400 before reading anything;
          // stopping it at the input means the user never sends one and never sees the error.
          // It counts UTF-16 units where QUERY_MAX_CHARS counts code points, so astral text
          // stops a little early: stricter than the server, never laxer, so nothing 400s.
          maxLength={256}
          onChange={handleChange}
        />
        {shownNote ? <div className="palette-note">{shownNote}</div> : null}
        <div id={statusId} className="sr-only" role="status" aria-atomic="true">
          {status}
        </div>
        {chatHits.length > 0 ? (
          <ul className="palette-hits palette-chats" aria-label={t("tabs.open_chats")}>
            {chatHits.map((x, index) => (
              <Fragment key={x.id}>
                {x.group !== chatHits[index - 1]?.group ? (
                  <li className="palette-group">{t(`live_now.group.${x.group}`)}</li>
                ) : null}
                <li>
                  <button
                    type="button"
                    className={index === activeIndex ? "hit hit-chat hit-active" : "hit hit-chat"}
                    data-session-id={x.id}
                    aria-current={index === activeIndex ? "true" : undefined}
                    onClick={() => openChat(x.id)}
                  >
                    <StateMark state={x.state} />
                    <HitAgents agents={agentsOf?.(x.id) ?? []} />
                    <span className="hit-title jp">{x.title}</span>
                    <span className="hit-at mono">{howLong(x.since, nowMs)}</span>
                    <HitLine words={x.line} asker={askerOf?.(x.id) ?? null} />
                  </button>
                </li>
              </Fragment>
            ))}
          </ul>
        ) : null}
        {termHits.length > 0 ? (
          <ul className="palette-hits palette-terminals" aria-label={t("terminals.title")}>
            {termHits.map((x, index) => (
              <li key={x.id}>
                <button
                  type="button"
                  className={
                    chatHits.length + index === activeIndex
                      ? "hit hit-terminal hit-active"
                      : "hit hit-terminal"
                  }
                  data-terminal-id={x.id}
                  aria-current={chatHits.length + index === activeIndex ? "true" : undefined}
                  onClick={() => openTerminal(x.id)}
                >
                  <span className="hit-heading">
                    <span className="hit-title jp">{x.title}</span>
                    {x.agent ? <AgentIcon agent={x.agent} label={x.program} size={14} /> : null}
                    <span className="chip dim">{x.program}</span>
                  </span>
                  <span className="hit-snippet">{x.caption}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <ul id={resultsId} className="palette-hits" aria-label="Session search results">
          {sessionHits.map((hit, hitIndex) => {
            const index = sessionsFrom + hitIndex;
            return (
              // The list is wholly replaced on every query and rows carry no per-row state, so
              // the index is a fine key; `hit.session_id` is not unique (catalog.py returns up to
              // HITS_PER_SESSION hits per session).
              <li key={index}>
                <button
                  type="button"
                  className={index === activeIndex ? "hit hit-active" : "hit"}
                  data-session-id={hit.session_id}
                  disabled={!hitsCurrent}
                  aria-current={index === activeIndex ? "true" : undefined}
                  onClick={() => openHit(hit.session_id)}
                >
                  <span className="hit-heading">
                    <HitAgents agents={agentsOf?.(hit.session_id) ?? []} />
                    <span className="hit-title jp">
                      {titleOf?.(hit.session_id, hit.title) ?? hit.title}
                    </span>
                    {archived?.(hit.session_id) ? (
                      <span className="hit-badge">Archived</span>
                    ) : null}
                    {roleChip(hit.role, assistantName) ? (
                      <span className="chip dim">{roleChip(hit.role, assistantName)}</span>
                    ) : null}
                    {hit.at ? (
                      <span className="hit-at mono">{timeLabel(hit.at, nowMs)}</span>
                    ) : null}
                  </span>
                  <HitLine words={hit.snippet} asker={askerOf?.(hit.session_id) ?? null} />
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
