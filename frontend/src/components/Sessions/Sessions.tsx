import * as Dropdown from "@radix-ui/react-dropdown-menu";
import {
  type DragEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  type SessionMetadata,
  type SessionMetadataApi,
  SessionMetadataError,
  type SessionMetadataPatch,
} from "../../clients/conversations/sessionMetadataApi";
import type { LiveNowState } from "../../state/liveNow";
import { isArchiveOnly } from "../../state/sessionOrganization";
import { documentVisibility } from "../../state/visibility";
import { Icon } from "../Icon/Icon";
import { RootLabel } from "../RootLabel/RootLabel";
import { rootScale } from "../Shell/useLayoutMode";
import { stopEscape, TabList, useMenuOpen } from "./TabList";
import "./Sessions.css";

const LABELS = {
  pin: "Pin",
  unpin: "Unpin",
  close: "Close",
  pinTab: "Pin",
  previewTab: "Preview. Double-click to keep it open.",
};

export interface SessionMetadataStore {
  sessions: readonly SessionMetadata[];
  loading: boolean;
  pending: ReadonlySet<string>;
  error: string | null;
  reload(): Promise<void>;
  update(sessionId: string, patch: SessionMetadataPatch): Promise<SessionMetadata | null>;
  remove(sessionId: string): Promise<boolean>;
  /** Delete a label only when `isArchiveOnly` holds for its freshest known row, quietly: it
   * never sets `error`. False with no request when there is no api, no known row, the row is
   * not archive-only, or it is already pending; false if the delete throws, keeping the row;
   * true once the row is dropped locally, whether the server deleted it or had already lost it
   * (404). */
  clearArchiveOnly(sessionId: string): Promise<boolean>;
}

/** Showing a window fires `visibilitychange` and `focus` together, and a person may switch back and
 * forth: the labels are read again at most this often. */
const REREAD_MS = 3_000;

const sameLabel = (a: SessionMetadata, b: SessionMetadata): boolean =>
  a.revision === b.revision &&
  a.title === b.title &&
  a.pinned === b.pinned &&
  a.archived === b.archived &&
  (a.unread ?? false) === (b.unread ?? false) &&
  (a.color ?? null) === (b.color ?? null);

/** The labels of this window's chats. Another window changes them too and tells no one, so they are
 * read again, quietly, when this window is shown or focused and after a save it refused. */
export function useSessionMetadata(
  api: SessionMetadataApi | undefined,
  now: () => number = Date.now,
): SessionMetadataStore {
  const [sessions, setSessions] = useState<readonly SessionMetadata[]>([]);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const readApi = useRef(api);
  const latest = useRef(sessions);
  latest.current = sessions;
  const pendingNow = useRef(new Set<string>());
  const removedIds = useRef(new Map<string, number>());
  const writtenIds = useRef(new Map<string, number>());
  const generation = useRef(0);
  const reading = useRef<"loud" | "quiet" | null>(null);
  const lastRead = useRef(Number.NEGATIVE_INFINITY);
  const clock = useRef(now);
  clock.current = now;
  /** A quiet read shows nothing but what it found: no loading, no error, and no word taken back
   * from a save that failed. One that takes over from a loud read still pending is loud itself. */
  const read = useCallback(
    async (asked: "loud" | "quiet") => {
      if (!api) {
        readApi.current = api;
        setLoading(false);
        return;
      }
      const kind = reading.current === "loud" ? "loud" : asked;
      const stamp = ++generation.current;
      reading.current = kind;
      lastRead.current = clock.current();
      if (kind === "loud") setLoading(true);
      try {
        const rows = await api.list();
        if (stamp !== generation.current) return;
        const visible = rows.filter((row) => {
          const removedAt = removedIds.current.get(row.session_id);
          if (removedAt === undefined) return true;
          if (stamp > removedAt) {
            removedIds.current.delete(row.session_id);
            return true;
          }
          return false;
        });
        const held = new Map(latest.current.map((row) => [row.session_id, row]));
        const savedMeanwhile = (id: string) => (writtenIds.current.get(id) ?? 0) >= stamp;
        // Only a row saved while this read ran outranks the server's: a label deleted and made again
        // elsewhere starts at revision 1, below the one held here.
        const merged = visible.map((row) => {
          const mine = held.get(row.session_id);
          if (!mine) return row;
          if (sameLabel(mine, row)) return mine;
          return mine.revision > row.revision && savedMeanwhile(row.session_id) ? mine : row;
        });
        const listed = new Set(merged.map((row) => row.session_id));
        // A row the server does not list is gone, unless it was saved while this read ran.
        for (const row of latest.current)
          if (savedMeanwhile(row.session_id) && !listed.has(row.session_id)) merged.push(row);
        // Nothing new keeps the list object, so a read on focus redraws nothing.
        if (
          merged.length !== latest.current.length ||
          merged.some((row) => held.get(row.session_id) !== row)
        ) {
          latest.current = merged;
          setSessions(merged);
        }
        setError((was) => (kind === "loud" || was === "load_failed" ? null : was));
      } catch {
        if (stamp === generation.current && kind === "loud") setError("load_failed");
      } finally {
        if (stamp === generation.current) {
          reading.current = null;
          readApi.current = api;
          setLoading(false);
        }
      }
    },
    [api],
  );
  const reload = useCallback(() => read("loud"), [read]);
  useEffect(() => {
    // The read of an api that went away is dropped, so it takes nothing over.
    reading.current = null;
    void reload();
    return () => {
      generation.current += 1;
    };
  }, [reload]);
  useEffect(() => {
    if (!api) return;
    const shown = () => {
      if (documentVisibility.hidden() || reading.current !== null) return;
      if (clock.current() - lastRead.current >= REREAD_MS) void read("quiet");
    };
    const stopListening = documentVisibility.onChange(shown);
    window.addEventListener("focus", shown);
    return () => {
      stopListening();
      window.removeEventListener("focus", shown);
    };
  }, [api, read]);
  const update = useCallback(
    async (sessionId: string, patch: SessionMetadataPatch) => {
      if (!api || pendingNow.current.has(sessionId)) return null;
      const row = latest.current.find((item) => item.session_id === sessionId);
      pendingNow.current.add(sessionId);
      setPending(new Set(pendingNow.current));
      try {
        const next = await api.patch(sessionId, row?.revision ?? 0, patch);
        writtenIds.current.set(sessionId, generation.current);
        const updated = latest.current.filter((item) => item.session_id !== sessionId);
        updated.push(next);
        latest.current = updated;
        setSessions(updated);
        setError(null);
        return next;
      } catch (cause) {
        const conflict = cause instanceof SessionMetadataError && cause.status === 409;
        setError(conflict ? "conflict" : "update_failed");
        if (conflict) void read("quiet");
        return null;
      } finally {
        pendingNow.current.delete(sessionId);
        setPending(new Set(pendingNow.current));
      }
    },
    [api, read],
  );
  const remove = useCallback(
    async (sessionId: string) => {
      if (!api || pendingNow.current.has(sessionId)) return false;
      const row = latest.current.find((item) => item.session_id === sessionId);
      pendingNow.current.add(sessionId);
      setPending(new Set(pendingNow.current));
      try {
        const removed = await api.remove(sessionId, row?.revision ?? 0);
        removedIds.current.set(sessionId, generation.current);
        const updated = latest.current.filter((item) => item.session_id !== sessionId);
        latest.current = updated;
        setSessions(updated);
        setError(null);
        return removed;
      } catch (cause) {
        const conflict = cause instanceof SessionMetadataError && cause.status === 409;
        setError(conflict ? "conflict" : "remove_failed");
        if (conflict) void read("quiet");
        return false;
      } finally {
        pendingNow.current.delete(sessionId);
        setPending(new Set(pendingNow.current));
      }
    },
    [api, read],
  );
  const clearArchiveOnly = useCallback(
    async (sessionId: string) => {
      const row = latest.current.find((item) => item.session_id === sessionId);
      if (!api || !row || !isArchiveOnly(row) || pendingNow.current.has(sessionId)) return false;
      pendingNow.current.add(sessionId);
      setPending(new Set(pendingNow.current));
      try {
        await api.remove(sessionId, row.revision, undefined, "archive-only");
        removedIds.current.set(sessionId, generation.current);
        const updated = latest.current.filter((item) => item.session_id !== sessionId);
        latest.current = updated;
        setSessions(updated);
        return true;
      } catch {
        return false;
      } finally {
        pendingNow.current.delete(sessionId);
        setPending(new Set(pendingNow.current));
      }
    },
    [api],
  );
  return {
    sessions,
    loading: loading || readApi.current !== api,
    pending,
    error,
    reload,
    update,
    remove,
    clearArchiveOnly,
  };
}

export interface TabMenuItem {
  label: string;
  /** A function runs only while the menu is open, so a check that measures the page runs then. */
  disabled?: boolean | (() => boolean);
  /** A line under the label in smaller dim type, tied to the item with `aria-describedby`: the
   * reason a disabled item is off. The item's name stays its label. */
  description?: string;
  onSelect(): void;
}

/** A file tab's label data: `name` is its real filename (any case, extension included); `ref` is
 * the full path shown as the tab's tooltip; `dirty` shows the unsaved-changes dot. */
export interface SessionTabFile {
  name: string;
  dirty: boolean;
  ref: string;
  /** A tab the next file replaces: drawn in italics until `onKeep` fires. */
  preview?: boolean;
}

/** Optional per-row slots: `lead` is drawn before the title inside the tab (what the tab is: a
 * terminal's icon, a Bot's face) and `mark` after it (its state); `state` and `since` place the row
 * in the list of all tabs; `pinnable: false` leaves out the row's Pin and keeps it from being
 * dropped among the pinned tabs. */
export interface SessionTabSlots {
  lead?: ReactNode;
  mark?: ReactNode;
  /** Words shown when the pointer rests on the tab (the model a chat runs on). */
  hint?: string;
  pinnable?: false;
  state?: LiveNowState;
  /** When the row entered `state`, as an ISO time. */
  since?: string;
  /** The name of the chat that handed this one its work, for the list of all tabs. */
  asker?: string;
}

export interface SessionTabsProps {
  /** A row carrying `file` renders as a file tab: its name splits into a shrinking stem and a
   * never-cut extension, shown in its real case. */
  sessions: readonly (SessionMetadata & { file?: SessionTabFile } & SessionTabSlots)[];
  selectedId: string | null;
  onSelect: (sessionId: string) => void;
  onClose: (sessionId: string) => void;
  /** A double click on a preview tab keeps it open. */
  onKeep?: (sessionId: string) => void;
  /** The folder a session runs in, shown inside its tab after the title. */
  folderOf?: (sessionId: string) => string | null;
  /** Pinned tabs show no close button. */
  pinned?: ReadonlySet<string>;
  onPin?: (sessionId: string, pinned: boolean) => void;
  /** Move a tab before `beforeId`, or to the end of its group when null. `onMove` also gets ids
   * from other strips and the rail. */
  onMove?: (sessionId: string, beforeId: string | null) => void;
  /** These follow Pin in the "Tab actions" menu; a tab with neither has no menu button. */
  menuFor?: (sessionId: string) => readonly TabMenuItem[];
  /** When true, the selected tab's label also carries `.conversation-title` (ConversationHeader's `tabs` mode). */
  asTitle?: boolean;
  /** Names the tablist `${paneLabel} tabs`; otherwise the existing language default. */
  paneLabel?: string;
  /** The pane's own active tab. Unless it is also `selectedId`, it gets `data-active` and a
   * dimmed selected look (a pane without the focus); `aria-selected` stays with `selectedId`. */
  activeId?: string | null;
  /** The clock the list of all tabs counts from. */
  nowMs?: number;
  /** Which of these tabs the list of all tabs may close as having nothing new. */
  closable?: (sessionIds: readonly string[]) => Promise<readonly string[]>;
}
const TAB_DRAG_TYPE = "text/x-viki-tab";

/** A file tab's name split for display: the extension is from the last "." onward, unless that
 * "." is the name's first character (a dotfile has no extension). */
function splitFileName(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? { stem: name, ext: "" } : { stem: name.slice(0, dot), ext: name.slice(dot) };
}

function TabMenu({
  title,
  selected,
  items,
}: {
  title: string;
  selected: boolean;
  items: readonly TabMenuItem[];
}): ReactElement {
  const { open, setOpen, trigger } = useMenuOpen();
  const menuId = useId();
  return (
    <Dropdown.Root open={open} onOpenChange={setOpen} modal={false}>
      <Dropdown.Trigger
        type="button"
        className="session-tab-menu"
        aria-label={`Tab actions: ${title}`}
        tabIndex={selected ? 0 : -1}
        {...trigger}
      >
        ⋯
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content className="menu-panel">
          {/* Built only while open: a `disabled` function runs then, not on every render. */}
          {open
            ? items.map((item, index) => {
                const describedBy = `${menuId}-description-${index}`;
                return (
                  <Dropdown.Item
                    key={item.label}
                    className={item.description ? "mi session-tab-menu-item-described" : "mi"}
                    disabled={
                      typeof item.disabled === "function"
                        ? item.disabled()
                        : (item.disabled ?? false)
                    }
                    aria-describedby={item.description ? describedBy : undefined}
                    onSelect={item.onSelect}
                  >
                    {item.label}
                    {item.description ? (
                      // Hidden from the item's name (its label alone); the description reads
                      // through aria-describedby.
                      <span id={describedBy} className="session-tab-menu-reason" aria-hidden="true">
                        {item.description}
                      </span>
                    ) : null}
                  </Dropdown.Item>
                );
              })
            : null}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

/** How far the strip has to scroll to show `tab` whole; 0 when it already does. To the right it
 * goes on to the next tab's start, so the strip begins with a whole tab. A tab wider than the
 * strip is shown from its start. Less than a pixel counts as shown, so rounding never nudges the
 * strip. */
function revealShift(strip: HTMLElement, tab: HTMLElement): number {
  const view = strip.getBoundingClientRect();
  const box = tab.getBoundingClientRect();
  if (box.left < view.left || box.width > view.width) return overAPixel(box.left - view.left);
  const least = overAPixel(Math.max(0, box.right - view.right));
  if (least === 0) return 0;
  const starts = [...strip.children].map((item) => item.getBoundingClientRect().left - view.left);
  return starts.find((start) => start >= least) ?? least;
}

const overAPixel = (shift: number) => (Math.abs(shift) < 1 ? 0 : shift);

export function SessionTabs({
  sessions,
  selectedId,
  onSelect,
  onClose,
  onKeep,
  folderOf,
  pinned,
  onPin,
  onMove,
  menuFor,
  asTitle,
  paneLabel,
  activeId,
  nowMs,
  closable,
}: SessionTabsProps): ReactElement {
  const text = LABELS;
  const groupOf = (id: string) => pinned?.has(id) ?? false;
  // The tab this strip's pane shows: its own active tab, else the selected one.
  const has = (id: string | null | undefined) =>
    id != null && sessions.some((item) => item.session_id === id);
  const shownId = (has(activeId) ? activeId : has(selectedId) ? selectedId : null) ?? null;
  const shownIndex = sessions.findIndex((item) => item.session_id === shownId);
  const shownTab = useRef<HTMLDivElement | null>(null);
  // What the last look found: which tab was shown, whether it was whole in view, and the strip's
  // width then.
  const seen = useRef<{ id: string | null; inView: boolean; width: number }>({
    id: null,
    inView: true,
    width: 0,
  });
  const tabCount = sessions.length;
  // A crowded strip scrolls, so it keeps the shown tab in view. A newly shown tab is always
  // brought into view. When tabs open, close or move, or the strip or that tab changes size (a
  // narrower window, a longer title), it is brought back only if it was whole in view before: a
  // strip the user scrolled away by hand stays where they put it. Only the strip's own scroll
  // moves; scrollIntoView would also shift a clipped ancestor (the shell, the page), which
  // nothing scrolls back. jsdom has no ResizeObserver.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the shown tab, its place and the tab count are the triggers; the effect reads only refs
  useEffect(() => {
    const tab = shownTab.current;
    const strip = tab?.parentElement;
    const last = seen.current;
    const newlyShown = last.id !== shownId;
    last.id = shownId;
    if (!tab || !strip) return;
    const look = () => {
      last.inView = revealShift(strip, tab) === 0;
      last.width = strip.clientWidth;
    };
    // A zoom sends a scroll of its own before the observer hears of the new width. That is not the
    // user scrolling away.
    const onScroll = () => {
      if (strip.clientWidth === last.width) look();
    };
    const keep = (always: boolean) => {
      const shift = always || last.inView ? revealShift(strip, tab) : 0;
      // Measured in screen pixels; `scrollLeft` counts the strip's own, which larger text sets apart.
      if (shift !== 0) strip.scrollLeft += shift / rootScale();
      look();
    };
    keep(newlyShown);
    strip.addEventListener("scroll", onScroll, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => keep(false));
    observer?.observe(strip);
    observer?.observe(tab);
    return () => {
      strip.removeEventListener("scroll", onScroll);
      observer?.disconnect();
    };
  }, [shownId, shownIndex, tabCount]);
  const stripRef = useRef<HTMLDivElement | null>(null);
  // A plain wheel turns only up and down, which a sideways strip ignores, and a crowded header
  // strip's bar is thin. Attached by hand: React's `onWheel` is passive and cannot cancel.
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const turn = (event: WheelEvent) => {
      // Ctrl+wheel zooms, and Shift+wheel or a side swipe already scrolls sideways.
      if (event.ctrlKey || event.shiftKey) return;
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      if (strip.scrollWidth <= strip.clientWidth) return;
      event.preventDefault();
      strip.scrollLeft += event.deltaY / rootScale();
    };
    strip.addEventListener("wheel", turn, { passive: false });
    return () => strip.removeEventListener("wheel", turn);
  }, []);
  const dropOn = (event: DragEvent<HTMLElement>, beforeId: string | null) => {
    const id = event.dataTransfer.getData(TAB_DRAG_TYPE);
    if (!onMove || !id) return;
    event.preventDefault();
    event.stopPropagation();
    if (id === beforeId) return;
    // An unpinnable row stays out of the pinned group: a drop on a pinned tab does nothing.
    const dragged = sessions.find((item) => item.session_id === id);
    if (dragged?.pinnable === false && beforeId !== null && groupOf(beforeId)) return;
    const from = sessions.findIndex((item) => item.session_id === id);
    const to = sessions.findIndex((item) => item.session_id === beforeId);
    if (beforeId !== null && from >= 0 && from < to && groupOf(id) === groupOf(beforeId)) {
      // A tab dragged right goes after its target: before the next tab of the group, else last.
      const next = sessions[to + 1]?.session_id;
      onMove(id, next !== undefined && groupOf(next) === groupOf(id) ? next : null);
      return;
    }
    onMove(id, beforeId);
  };
  const strip = (
    <div
      ref={stripRef}
      className="session-tabs"
      role="tablist"
      aria-label={paneLabel ? `${paneLabel} tabs` : "Sessions"}
      onDragOver={onMove ? (event) => event.preventDefault() : undefined}
      onDrop={onMove ? (event) => dropOn(event, null) : undefined}
    >
      {sessions.map((session) => {
        const folder = folderOf?.(session.session_id) ?? null;
        const pinnable = session.pinnable !== false;
        const isPinned = pinnable && (pinned?.has(session.session_id) ?? false);
        const title = session.title || session.session_id;
        const pinItem =
          onPin && pinnable
            ? [
                {
                  label: isPinned ? text.unpin : text.pin,
                  onSelect: () => onPin(session.session_id, !isPinned),
                },
              ]
            : [];
        const menuItems = [...pinItem, ...(menuFor?.(session.session_id) ?? [])];
        const file = session.file;
        const fileName = file ? splitFileName(file.name) : null;
        return (
          // biome-ignore lint/a11y/noStaticElementInteractions: a drag source and drop target around real buttons; the keyboard move is Ctrl+Shift+Arrow
          <div
            className="session-tab"
            role="presentation"
            key={session.session_id}
            ref={session.session_id === shownId ? shownTab : undefined}
            data-selected={session.session_id === selectedId}
            data-preview={file?.preview || undefined}
            data-active={
              (session.session_id === activeId && session.session_id !== selectedId) || undefined
            }
            draggable={onMove ? true : undefined}
            onDragStart={
              onMove
                ? (event) => event.dataTransfer.setData(TAB_DRAG_TYPE, session.session_id)
                : undefined
            }
            onDrop={onMove ? (event) => dropOn(event, session.session_id) : undefined}
          >
            <button
              type="button"
              className="session-tab-select"
              role="tab"
              id={`session-tab-${session.session_id}`}
              aria-controls={
                session.session_id === selectedId
                  ? `conversation-panel-${session.session_id}`
                  : undefined
              }
              aria-selected={session.session_id === selectedId}
              tabIndex={session.session_id === shownId ? 0 : -1}
              title={file?.preview ? text.previewTab : session.hint}
              onClick={() => onSelect(session.session_id)}
              onDoubleClick={file?.preview ? () => onKeep?.(session.session_id) : undefined}
              onKeyDown={(event) => {
                if (event.target !== event.currentTarget || event.nativeEvent.isComposing) return;
                const index = sessions.findIndex((item) => item.session_id === session.session_id);
                if (
                  onMove &&
                  event.ctrlKey &&
                  event.shiftKey &&
                  (event.key === "ArrowLeft" || event.key === "ArrowRight")
                ) {
                  event.preventDefault();
                  const left = event.key === "ArrowLeft";
                  const neighbour = sessions[left ? index - 1 : index + 1];
                  if (neighbour)
                    onMove(
                      session.session_id,
                      left ? neighbour.session_id : (sessions[index + 2]?.session_id ?? null),
                    );
                  return;
                }
                const nextIndex =
                  event.key === "ArrowRight"
                    ? (index + 1) % sessions.length
                    : event.key === "ArrowLeft"
                      ? (index + sessions.length - 1) % sessions.length
                      : event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? sessions.length - 1
                          : null;
                if (nextIndex !== null) {
                  event.preventDefault();
                  const next = sessions[nextIndex];
                  if (next) onSelect(next.session_id);
                  const nodes = event.currentTarget
                    .closest('[role="tablist"]')
                    ?.querySelectorAll<HTMLElement>('[role="tab"]');
                  nodes?.[nextIndex]?.focus();
                  return;
                }
                if (event.key === "Delete") {
                  event.preventDefault();
                  if (!isPinned) onClose(session.session_id);
                  return;
                }
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelect(session.session_id);
                }
              }}
            >
              {session.lead ? <span className="session-tab-lead">{session.lead}</span> : null}
              <span
                className={
                  asTitle && session.session_id === selectedId
                    ? "session-tab-label conversation-title"
                    : "session-tab-label"
                }
                title={file?.ref ?? (session.hint ? `${title} · ${session.hint}` : title)}
              >
                {file && fileName ? (
                  <>
                    <span className="session-tab-stem">{fileName.stem}</span>
                    <span className="session-tab-ext">{fileName.ext}</span>
                    {file.preview ? <span className="sr-only"> (preview)</span> : null}
                    {file.dirty ? (
                      <span className="session-tab-dirty" role="img" aria-label="Unsaved changes">
                        ●
                      </span>
                    ) : null}
                  </>
                ) : (
                  session.title || session.session_id
                )}
              </span>
              {session.mark ? <span className="session-tab-mark">{session.mark}</span> : null}
              {folder ? (
                <>
                  {" "}
                  <RootLabel text={folder} />
                </>
              ) : null}
            </button>
            {onPin && isPinned ? (
              <button
                type="button"
                className="session-tab-pin"
                tabIndex={session.session_id === selectedId ? 0 : -1}
                aria-pressed="true"
                aria-label={`${text.pinTab}: ${title}`}
                data-pin-for={session.session_id}
                onKeyDown={stopEscape}
                onClick={() => onPin(session.session_id, false)}
              >
                <Icon name="pin" size={12} />
              </button>
            ) : null}
            {menuItems.length > 0 ? (
              <TabMenu
                title={title}
                selected={session.session_id === selectedId}
                items={menuItems}
              />
            ) : null}
            {isPinned ? null : (
              <button
                type="button"
                className="session-tab-close"
                tabIndex={session.session_id === selectedId ? 0 : -1}
                aria-label={`${text.close}: ${title}`}
                onKeyDown={stopEscape}
                onClick={(event) => {
                  event.stopPropagation();
                  onClose(session.session_id);
                }}
              >
                ×
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
  return (
    <div className="session-strip">
      {strip}
      {sessions.length >= 4 ? (
        <TabList
          rows={sessions.map((row) => ({ ...row, title: row.title || row.session_id }))}
          shownId={shownId}
          isPinned={(id) => groupOf(id)}
          nowMs={nowMs}
          closable={closable}
          onSelect={onSelect}
          onClose={onClose}
        />
      ) : null}
    </div>
  );
}
