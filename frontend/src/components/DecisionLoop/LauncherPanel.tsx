/**
 * The launcher panel: the dialog the launcher
 * opens beside itself. Purely presentational — it draws `view` and `checking` as given; the
 * caller (App) owns calling `openLauncher()` when the panel opens and keeping `checking`
 * true meanwhile, same as `anchor` and `nowMs` are the caller's own live values, not read here.
 *
 * Positioning: opens toward whichever side — above or
 * below, left or right of the draggable launcher (`anchor`, the same `{right, bottom, size}` px
 * useLauncherPosition.ts already keeps) — currently has more room, flips as the launcher
 * moves near an edge, and keeps the whole panel at least `PANEL_INSET` px inside the window (the
 * same figure useLauncherPosition.ts keeps for the launcher itself). Below a 560x480 window it
 * fills the window instead (`dloop-panel--full`); `placePanel`'s own rect goes unused then. Both
 * react to window resizes and appearance scale changes — `anchor` alone cannot see the
 * window shrink around a launcher that has not itself moved.
 *
 * Resizing: `wanted` is the user's preferred size, read once from `savedSize` at
 * mount (this component remounts per open); `preview` holds a per-axis value while a resize
 * handle is mid-drag, else null. `placePanel` clamps `preview ?? wanted` into whichever side's
 * room it placed the panel in (`maxWidth`/`maxHeight`) for the actual render — a render-time clamp
 * this file never itself saves. Not full-window and given `onSaveSize`, the dialog carries
 * `data-grow-x`/`data-grow-y` (which outer edge actually moves when that axis grows) and a
 * ResizeHandle (Shell/ResizeHandle.tsx) per axis, flush with that edge (LauncherPanel.css); a
 * commit sets `wanted` for that axis and calls `onSaveSize` with the pair.
 *
 * The floating panel leaves the page and launcher interactive. Only the full-window sheet uses
 * `useModalFocus` to trap focus and make the background inert. In either layout Escape closes an
 * open menu or cancels a resize before it reaches voice and finally the panel itself.
 */
import {
  type CSSProperties,
  type ReactElement,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type {
  FeedbackReason,
  FeedbackValue,
  ItemAction,
  ItemView,
  LauncherView,
} from "../../clients/decisionLoop/types";
import { clampResize } from "../../state/layout";
import { useModalFocus } from "../Dialog/useModalFocus";
import { Icon } from "../Icon/Icon";
import { Loading } from "../Loading/Loading";
import { ResizeHandle, type ResizeHandleProps } from "../Shell/ResizeHandle";
import { ItemCard } from "./ItemCard";
import { useLauncherViewport } from "./useLauncherPosition";
import { statusLine } from "./wording";
import "./LauncherPanel.css";

export type LauncherMenuChoice =
  | "pause_hour"
  | "pause_tomorrow"
  | "resume"
  | "focus_hour"
  | "end_focus"
  | "open_decision";

/** The weekly check card's two buttons: Check and Skip this week. */
export type ReviewChoice = "check" | "skip";

export interface LauncherPanelAnchor {
  right: number;
  bottom: number;
  size: number;
}

export interface LauncherPanelProps {
  view: LauncherView | null;
  onRetry: () => void;
  loadError?: string | null;
  feedbackFailed?: boolean;
  checking: boolean;
  anchor: LauncherPanelAnchor;
  /** The launcher button owns its own toggle/drag and receives focus if the opener is gone. */
  returnFocus: () => HTMLElement | null;
  onClose: () => void;
  onAction: (action: ItemAction, item: ItemView) => void;
  /** Answers whether the server saved it. */
  onFeedback: (item: ItemView, value: FeedbackValue, reason?: FeedbackReason) => Promise<boolean>;
  /** ItemCard's `startKey`s of the actions still on their way. */
  pending?: ReadonlySet<string>;
  onMenu: (choice: LauncherMenuChoice) => void;
  /** The weekly check card's Check/Skip this week, shown only while `view.review.due`. */
  onReview: (choice: ReviewChoice) => void;
  /** VIKI's chat (LauncherChat), rendered as-is in its own region at the panel's foot. */
  chat: ReactNode;
  nowMs: number;
  /** "W,H" pixels, read once at mount (this component remounts per open); missing or malformed
   * falls back to 380x480, each axis clamped up to at least MIN_PANEL_WIDTH/MIN_PANEL_HEIGHT. */
  savedSize?: string | null;
  /** Called with the next "W,H" once a resize handle commits a resize or a reset. Absent: no
   * resize handles render at all, even with room beside the launcher. */
  onSaveSize?: (value: string) => void;
  /** Escape's first stop: true keeps the panel open (e.g. to end a voice conversation
   * first); anything else (false, or no `onEscape` at all) closes the panel. */
  onEscape?: () => boolean;
  /** "message" focuses the Message VIKI textarea inside `chat` on open. Defaults to More. */
  initialFocus?: "first" | "message";
}

interface Viewport {
  width: number;
  height: number;
}

/** The panel's own preferred width/height, independent of how much room is actually beside the
 * launcher right now (`PanelRect`'s own width/height below is this, render-time clamped). */
interface PanelSize {
  width: number;
  height: number;
}

/** Per-axis "mid-drag" value; `null` on an axis that is not currently being dragged, so the
 * render can fall back to `wanted` for it (`preview ?? wanted`). */
interface PanelPreview {
  width: number | null;
  height: number | null;
}

const NO_PREVIEW: PanelPreview = { width: null, height: null };

interface PanelRect extends PanelSize {
  left: number;
  top: number;
  /** Available width, raised to the minimum when the panel overlaps the launcher. */
  maxWidth: number;
  /** Available height after PANEL_GAP, raised to the minimum when needed. */
  maxHeight: number;
  /** Which edge grows when width grows: "left" iff spaceLeft >= spaceRight. */
  growX: "left" | "right";
  /** Which edge grows when height grows: "up" iff spaceAbove >= spaceBelow. */
  growY: "up" | "down";
}

/** `ResizeHandle`'s own `onCommit` intent; this file's two handles never set `collapsible`, so
 * only "resize" (a drag or an arrow key) and "reset" (Enter or a double-click) ever arrive. */
type ResizeIntent = Parameters<ResizeHandleProps["onCommit"]>[1];

/** Keeps the whole panel inside the window; the same figure useLauncherPosition.ts keeps for the
 * launcher itself. */
const PANEL_INSET = 8;
const PANEL_GAP = 8;
/** Preferred size. Only the 560x480 full-window threshold and the 8px inset above are fixed,
 * not these: picked so the panel visibly sits beside the launcher above that threshold. Also the
 * resize handles' own `defaultValue` and the size a reset restores. */
const PANEL_WIDTH = 380;
const PANEL_HEIGHT = 480;
/** The smallest floating panel keeps room for the chat controls on both axes. */
const MIN_PANEL_WIDTH = 320;
const MIN_PANEL_HEIGHT = 440;
const SAVED_SIZE_PATTERN = /^(\d{1,4}),(\d{1,4})$/;

/** Clamps a `[pos, pos + size]` box so it stays at least PANEL_INSET px inside `[0, limit]`,
 * shrinking the margin — never flipping the box outside the window — if `size` alone leaves no
 * room for both insets. */
function clampBox(pos: number, size: number, limit: number): number {
  const maxPos = Math.max(PANEL_INSET, limit - PANEL_INSET - size);
  return clampResize(pos, PANEL_INSET, maxPos);
}

/** `null` for a missing or malformed value, the same split useLauncherPosition.ts's own
 * tryParsePosition makes, so a caller can tell "nothing usable" apart from "use the defaults"
 * below. Each axis clamps up only to its own minimum — the pattern's four digits already cap it
 * at 9999. */
function tryParseSize(saved: string | null | undefined): PanelSize | null {
  const match = saved ? SAVED_SIZE_PATTERN.exec(saved) : null;
  const width = match?.[1];
  const height = match?.[2];
  if (width === undefined || height === undefined) return null;
  return {
    width: clampResize(Number(width), MIN_PANEL_WIDTH, 9999),
    height: clampResize(Number(height), MIN_PANEL_HEIGHT, 9999),
  };
}

function parseSize(saved: string | null | undefined): PanelSize {
  return tryParseSize(saved) ?? { width: PANEL_WIDTH, height: PANEL_HEIGHT };
}

/** Where the panel sits beside the launcher: the side (above/below, left/right) with more room
 * right now, and that side's own room (`maxWidth`/`maxHeight`) and growing edge (`growX`/`growY`)
 * for the resize handles. Only meaningful outside compact mode. `preferred` is
 * `preview ?? wanted`; the returned `width`/`height` is `preferred` clamped into that
 * room — a render-time clamp this file never itself saves. */
function placePanel(
  anchor: LauncherPanelAnchor,
  viewport: Viewport,
  preferred: PanelSize,
): PanelRect {
  const launcherLeft = viewport.width - anchor.right - anchor.size;
  const launcherTop = viewport.height - anchor.bottom - anchor.size;
  const launcherRight = launcherLeft + anchor.size;
  const launcherBottom = launcherTop + anchor.size;

  const spaceAbove = launcherTop;
  const spaceBelow = viewport.height - launcherBottom;
  const spaceLeft = launcherLeft;
  const spaceRight = viewport.width - launcherRight;

  const growX: "left" | "right" = spaceLeft >= spaceRight ? "left" : "right";
  const growY: "up" | "down" = spaceAbove >= spaceBelow ? "up" : "down";
  // Short windows can fit the panel beside the launcher even when it cannot fit above or
  // below it. Reserve room for the button at the largest saved or dragged size, too.
  const verticalRoom = Math.max(spaceAbove, spaceBelow) - PANEL_INSET - PANEL_GAP;
  const horizontalRoom = Math.max(spaceLeft, spaceRight);
  const beside = verticalRoom < MIN_PANEL_HEIGHT && horizontalRoom >= MIN_PANEL_WIDTH + PANEL_INSET;
  const maxWidth = Math.max(
    MIN_PANEL_WIDTH,
    horizontalRoom - (beside ? PANEL_INSET + PANEL_GAP : 0),
  );
  const maxHeight = Math.max(MIN_PANEL_HEIGHT, verticalRoom);

  const height = clampResize(preferred.height, MIN_PANEL_HEIGHT, maxHeight);
  const width = clampResize(preferred.width, MIN_PANEL_WIDTH, maxWidth);

  const top =
    growY === "up"
      ? clampBox(launcherTop - PANEL_GAP - height, height, viewport.height)
      : clampBox(launcherBottom + PANEL_GAP, height, viewport.height);
  const offset = beside ? anchor.size + PANEL_GAP : 0;
  const left = clampBox(
    growX === "left" ? launcherRight - width - offset : launcherLeft + offset,
    width,
    viewport.width,
  );

  return { left, top, width, height, maxWidth, maxHeight, growX, growY };
}

interface MenuEntry {
  choice: LauncherMenuChoice;
  label: string;
}

/** The header "⋯" menu's rows, by state: "Resume"
 * replaces the two pause rows while paused; "End focus" replaces "Focus for 1 hour" while a
 * focus spell is on; "Open Decision" is always last. */
function menuEntries(view: LauncherView | null): MenuEntry[] {
  if (!view) return [{ choice: "open_decision", label: "Open Decision" }];
  const entries: MenuEntry[] =
    view.state === "paused"
      ? [{ choice: "resume", label: "Resume" }]
      : [
          { choice: "pause_hour", label: "Pause for 1 hour" },
          { choice: "pause_tomorrow", label: "Pause until tomorrow" },
        ];
  entries.push(
    view.focus_until !== null
      ? { choice: "end_focus", label: "End focus" }
      : { choice: "focus_hour", label: "Focus for 1 hour" },
  );
  entries.push({ choice: "open_decision", label: "Open Decision" });
  return entries;
}

function heldBackCount(count: number): string {
  return count === 1 ? "1 thing" : `${count} things`;
}

/** The weekly check card's question, shown only while `view.review.due`. */
function reviewCardText(count: number): string {
  return `Weekly check: ${heldBackCount(count)} VIKI held back last week. Was it right?`;
}

function loadFailure(code: string | null | undefined): string {
  switch (code) {
    case "busy":
      return "Decision is busy. Try again shortly.";
    case "timeout":
      return "Checking suggestions took too long.";
    case "invalid_response":
      return "VIKI couldn't read the suggestions it received.";
    case "unauthorized":
    case "forbidden_origin":
      return "Reopen the window to reconnect to Decision.";
    default:
      return "Couldn't load suggestions.";
  }
}

export function LauncherPanel({
  view,
  onRetry,
  loadError,
  feedbackFailed,
  checking,
  anchor,
  returnFocus,
  onClose,
  onAction,
  onFeedback,
  pending,
  onMenu,
  onReview,
  chat,
  nowMs,
  savedSize,
  onSaveSize,
  onEscape,
  initialFocus,
}: LauncherPanelProps): ReactElement {
  const dialogRef = useRef<HTMLDivElement>(null);
  const dialogId = useId();
  const viewport = useLauncherViewport();
  const full = viewport.compact;
  const [menuOpen, setMenuOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement>(null);
  const menuToggleRef = useRef<HTMLButtonElement>(null);
  const menuItemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  // Read once at mount ("W, H"): the panel remounts per open, so (unlike
  // useLauncherPosition.ts's own `saved`, which lives through the launcher's whole mounted life)
  // a later `savedSize` change while this panel is already open needs no adoption effect.
  const [wanted, setWanted] = useState<PanelSize>(() => parseSize(savedSize));
  const [preview, setPreview] = useState<PanelPreview>(NO_PREVIEW);

  function handleEscape(): void {
    if (onEscape?.()) return;
    onClose();
  }

  // "message" focuses VIKI's own composer (inside `chat`, below) instead of the first
  // control — e.g. Alt+T/Alt+V opening the panel by keyboard straight into typing or talking.
  // Mount-time only, the same reason `wanted` above reads `savedSize` only once. A layout effect,
  // not a plain one: it must populate this ref before useModalFocus's own layout effect just
  // below reads `initialFocusRef.current` to place the first focus, and React flushes a single
  // component's layout effects in the order they were called.
  const messageFocusRef = useRef<HTMLElement | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: mount-time only, per initialFocus's own contract (see above).
  useLayoutEffect(() => {
    if (initialFocus === "message") {
      messageFocusRef.current =
        dialogRef.current?.querySelector<HTMLElement>('textarea[aria-label="Message VIKI"]') ??
        null;
    }
  }, []);

  useModalFocus({
    active: full,
    dialogRef,
    initialFocusRef: messageFocusRef,
    onDismiss: handleEscape,
    restoreFocus: returnFocus,
  });

  // Keep the opener and the current focus across chat updates and launcher drags.
  const handlers = useRef({ onClose, handleEscape, returnFocus });
  handlers.current = { onClose, handleEscape, returnFocus };
  useLayoutEffect(() => {
    const panel = dialogRef.current;
    if (full || !panel) return;
    const opener = document.activeElement;
    let outside = false;
    const message = messageFocusRef.current;
    const first =
      message?.isConnected && !message.matches(":disabled") ? message : menuToggleRef.current;
    first?.focus({ preventScroll: true });

    const onOutside = (event: PointerEvent | FocusEvent): void => {
      const target = event.target;
      if (outside || !(target instanceof Element) || panel.contains(target)) return;
      if (event.type === "focusin") {
        // Tab is free to leave the panel. Dismiss when another modal takes focus so a
        // later compact resize cannot make the two dialogs inert each other.
        if (!target.closest('[aria-modal="true"]')) return;
      } else if (
        handlers.current.returnFocus()?.contains(target) ||
        document.querySelector('[aria-modal="true"]')
      ) {
        // The launcher owns its click and drag. A modal owns its own outside presses.
        return;
      }
      outside = true;
      handlers.current.onClose();
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229
      )
        return;
      // Tab can move to the page or a terminal, which then owns its own Escape.
      const target = event.target;
      if (
        target instanceof Element &&
        target !== document.body &&
        !panel.contains(target) &&
        !handlers.current.returnFocus()?.contains(target)
      )
        return;
      if (
        document.querySelector('[aria-modal="true"], [role="menu"], .resize-handle[data-dragging]')
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      handlers.current.handleEscape();
    };

    window.addEventListener("pointerdown", onOutside, true);
    window.addEventListener("focusin", onOutside, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onOutside, true);
      window.removeEventListener("focusin", onOutside, true);
      window.removeEventListener("keydown", onKeyDown, true);
      if (outside || !panel.contains(document.activeElement)) return;
      const target =
        opener instanceof HTMLElement && opener !== document.body && opener.isConnected
          ? opener
          : handlers.current.returnFocus();
      target?.focus({ preventScroll: true });
    };
  }, [full]);

  // ResizeHandle cancels a drag by previewing the old clamped size in its layout effect.
  // Clear that preview after the handles update so the panel can use its preferred size again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the placement change cancels the preview.
  useLayoutEffect(() => {
    setPreview(NO_PREVIEW);
  }, [viewport, anchor.right, anchor.bottom, anchor.size]);

  // Copied from ItemCard.tsx's own "⋯" menu effect (itself copied from TopBar/HelpMenu.tsx):
  // Escape closes and returns focus to the toggle, Up/Down cycle the menu's own items, an
  // outside click or focus move closes it, and the first item takes focus as soon as it opens.
  useEffect(() => {
    if (!menuOpen) return;
    function onWindowKeyDown(event: globalThis.KeyboardEvent): void {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.stopImmediatePropagation();
        setMenuOpen(false);
        menuToggleRef.current?.focus();
        return;
      }
      if (!menuWrapRef.current?.contains(event.target as Node)) return;
      if (event.key === "Tab") {
        setMenuOpen(false);
        return;
      }
      const items = menuItemRefs.current.filter(
        (el): el is HTMLButtonElement => el?.isConnected === true,
      );
      if (items.length === 0) return;
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === "ArrowDown") {
        event.preventDefault();
        items[current < 0 ? 0 : (current + 1) % items.length]?.focus();
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        items[
          current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length
        ]?.focus();
      }
    }
    function onOutside(event: globalThis.MouseEvent | FocusEvent): void {
      if (menuWrapRef.current && !menuWrapRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    }
    window.addEventListener("keydown", onWindowKeyDown);
    window.addEventListener("mousedown", onOutside);
    window.addEventListener("focusin", onOutside);
    menuItemRefs.current[0]?.focus();
    return () => {
      window.removeEventListener("keydown", onWindowKeyDown);
      window.removeEventListener("mousedown", onOutside);
      window.removeEventListener("focusin", onOutside);
    };
  }, [menuOpen]);

  function closeMenu(): void {
    setMenuOpen(false);
    menuToggleRef.current?.focus();
  }

  const preferred: PanelSize = {
    width: preview.width ?? wanted.width,
    height: preview.height ?? wanted.height,
  };
  const rect = full ? null : placePanel(anchor, viewport, preferred);
  const style: CSSProperties = rect
    ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
    : {};
  const entries = menuEntries(view);
  // The resize handles need both: not full window, and a caller that actually wants a size
  // saved. Carrying `rect`'s own placement maths through one variable means every attribute
  // and handle below reads (and TypeScript narrows) one value instead of re-deriving "is this
  // the resizable case" at each site.
  const resizeRect = onSaveSize ? rect : null;

  function previewWidth(next: number): void {
    setPreview((current) => ({ ...current, width: next }));
  }

  function previewHeight(next: number): void {
    setPreview((current) => ({ ...current, height: next }));
  }

  function commitWidth(next: number, intent: ResizeIntent): void {
    setPreview((current) => ({ ...current, width: null }));
    const width = intent === "reset" ? PANEL_WIDTH : next;
    setWanted((current) => ({ ...current, width }));
    onSaveSize?.(`${width},${wanted.height}`);
  }

  function commitHeight(next: number, intent: ResizeIntent): void {
    setPreview((current) => ({ ...current, height: null }));
    const height = intent === "reset" ? PANEL_HEIGHT : next;
    setWanted((current) => ({ ...current, height }));
    onSaveSize?.(`${wanted.width},${height}`);
  }

  return (
    <div
      ref={dialogRef}
      id={resizeRect ? dialogId : undefined}
      className={full ? "dloop-panel dloop-panel--full" : "dloop-panel"}
      style={style}
      role="dialog"
      aria-modal={full ? true : undefined}
      aria-label="VIKI"
      tabIndex={-1}
      data-grow-x={resizeRect?.growX}
      data-grow-y={resizeRect?.growY}
    >
      <header className="dloop-panel-header">
        <div className="dloop-panel-heading">
          <h2 className="dloop-panel-title">Decision</h2>
          <div className="dloop-panel-menu-wrap" ref={menuWrapRef}>
            <button
              type="button"
              ref={menuToggleRef}
              className="btn txt sm dloop-panel-menu-toggle"
              aria-label="More"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((shown) => !shown)}
            >
              ⋯
            </button>
            {menuOpen ? (
              <div className="dloop-panel-menu menu-panel" role="menu" aria-label="More">
                {entries.map((entry, index) => (
                  <button
                    key={entry.choice}
                    type="button"
                    role="menuitem"
                    className="mi"
                    ref={(el) => {
                      menuItemRefs.current[index] = el;
                    }}
                    onClick={() => {
                      closeMenu();
                      onMenu(entry.choice);
                    }}
                  >
                    {entry.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className="btn txt sm dloop-panel-close"
            aria-label="Close Decision"
            title="Close Decision"
            onClick={onClose}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
        {view ? <p className="dloop-panel-status">{statusLine(view, nowMs)}</p> : null}
        {view?.state === "off" ? (
          <button
            type="button"
            className="btn txt sm dloop-panel-turn-on"
            onClick={() => onMenu("open_decision")}
          >
            Turn on in Decision
          </button>
        ) : null}
      </header>
      <div className="dloop-panel-body">
        {feedbackFailed ? <p role="alert">Couldn't save your feedback.</p> : null}
        {checking ? (
          <Loading>Checking…</Loading>
        ) : !view ? (
          <div className="dloop-button-row">
            <span role="alert">{loadFailure(loadError)}</span>
            <button type="button" className="btn alt sm" onClick={onRetry}>
              Retry
            </button>
          </div>
        ) : view.items.length > 0 ? (
          <div className="dloop-panel-items">
            {view.items.map((item) => (
              <ItemCard
                key={item.item_key}
                item={item}
                onAction={(action) => onAction(action, item)}
                onFeedback={(value, reason) => onFeedback(item, value, reason)}
                pending={pending}
              />
            ))}
          </div>
        ) : (
          <p className="dloop-panel-empty">Nothing needs you right now.</p>
        )}
      </div>
      {view?.review.due ? (
        <div className="dloop-panel-review">
          <p className="dloop-panel-review-text">{reviewCardText(view.review.count)}</p>
          <div className="dloop-panel-review-actions">
            <button type="button" className="btn go sm" onClick={() => onReview("check")}>
              Check
            </button>
            <button type="button" className="btn alt sm" onClick={() => onReview("skip")}>
              Skip this week
            </button>
          </div>
        </div>
      ) : null}
      <div className="dloop-panel-chat">{chat}</div>
      {resizeRect ? (
        <>
          <ResizeHandle
            label="Resize panel width"
            controls={dialogId}
            orientation="vertical"
            growDirection={resizeRect.growX === "left" ? -1 : 1}
            value={resizeRect.width}
            min={MIN_PANEL_WIDTH}
            max={resizeRect.maxWidth}
            defaultValue={PANEL_WIDTH}
            resetAtEqual={wanted.width !== PANEL_WIDTH}
            onPreview={previewWidth}
            onCommit={commitWidth}
          />
          <ResizeHandle
            label="Resize panel height"
            controls={dialogId}
            orientation="horizontal"
            growDirection={resizeRect.growY === "up" ? -1 : 1}
            value={resizeRect.height}
            min={MIN_PANEL_HEIGHT}
            max={resizeRect.maxHeight}
            defaultValue={PANEL_HEIGHT}
            resetAtEqual={wanted.height !== PANEL_HEIGHT}
            onPreview={previewHeight}
            onCommit={commitHeight}
          />
        </>
      ) : null}
    </div>
  );
}
