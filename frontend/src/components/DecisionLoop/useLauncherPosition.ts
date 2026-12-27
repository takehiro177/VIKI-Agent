/**
 * useLauncherPosition: where the chat launcher sits, in CSS pixels from the window's
 * bottom-right corner ("right"/"bottom", the same pair a caller passes straight into
 * `style={{ right, bottom }}`). Owns dragging (Pointer Events, a 4 px threshold before a press
 * counts as a drag), Alt+arrow and Home keyboard moves, clamping the whole `size` px circle at
 * least 8 px inside the window, and debouncing the "R,B" save handed to `onSave`.
 *
 * Those pixels are the page's own: the appearance setting scales the page with
 * `html { zoom: var(--font-scale) }`, which scales `right`, `bottom` and `size` but neither
 * `innerWidth`/`innerHeight` nor a pointer's `clientX`/`clientY`. The clamp and the drag
 * therefore divide the window's size and the pointer's travel by that scale; without it the
 * launcher could be parked, and saved, outside the window at every scale above 1.
 *
 * `saved` is adopted at mount, the same moment it is clamped ("on load"), and again whenever it
 * later changes, including a settings update from another window. A missing or
 * malformed value starts from (20, 176); a later change that is missing or malformed instead
 * keeps the current position (there is no "on load" fallback to revert to once something real is
 * already showing).
 *
 * A later `saved` change is adopted (parsed, then clamped) unless: a drag or pointer press is
 * in progress, so an external change never yanks the launcher out from under a held pointer; the
 * value is one of the recent strings this hook handed to `onSave`, its own echo coming back
 * through settings, so a successful save never reads back as a jump; or the value is malformed.
 * An adopted value is a sync, never a move: it is never itself handed back to `onSave`.
 *
 * Every window `resize`, and every change of the scale, re-clamps the current position to fit,
 * but a clamp alone is never a reason to save: only a real move (a drag past the threshold, an
 * arrow nudge or a Home reset) schedules the debounced save, and only while `writable`.
 * A drag previews until release. Cancellation or lost pointer capture restores its starting
 * position within the current window without disturbing a previous move's pending save.
 *
 * `endedDrag()` is a read-and-clear flag: it answers `true` exactly once, right after a
 * pointer-up that ended a real drag, so the launcher's click handler (which a browser fires
 * right after that pointer-up) can skip the toggle it would otherwise open. A press-release
 * under the 4 px threshold is a click: it never sets the flag and never moves the launcher.
 */
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { clampResize } from "../../state/layout";
import { rootScale, subscribeRootScale } from "../Shell/useLayoutMode";

export interface UseLauncherPositionOptions {
  /** The persisted "R,B" string (each 0-9999), or null/undefined when there is none yet. */
  saved: string | null | undefined;
  /** Whether a save can run right now (settings ready and not read-only). */
  writable: boolean;
  /** Called with the next "R,B" string, debounced 300 ms, only while `writable`. */
  onSave: (value: string) => void;
  /** The launcher's diameter in CSS pixels. Default 60. */
  size?: number;
}

export interface LauncherPositionBind {
  onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerCancel: (event: PointerEvent<HTMLButtonElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
}

export interface UseLauncherPositionResult {
  right: number;
  bottom: number;
  compact: boolean;
  dragging: boolean;
  bind: LauncherPositionBind;
  /** Reads and clears the "a real drag just ended" flag; see the module doc above. */
  endedDrag: () => boolean;
}

interface Position {
  right: number;
  bottom: number;
}

const MIN_INSET = 8;
const DRAG_THRESHOLD = 4;
const ARROW_STEP = 16;
const SAVE_DEBOUNCE_MS = 300;
// 176 keeps the circle above the message box at rest in a narrow window, so it covers none of
// Send, Steer or Stop there (measured at 400 px and at 720 px zoomed to 200%).
const DEFAULT_POSITION: Position = { right: 20, bottom: 176 };
const SAVED_PATTERN = /^(\d{1,4}),(\d{1,4})$/;

const ARROW_DELTAS: Record<string, Position> = {
  ArrowLeft: { right: ARROW_STEP, bottom: 0 },
  ArrowRight: { right: -ARROW_STEP, bottom: 0 },
  ArrowUp: { right: 0, bottom: ARROW_STEP },
  ArrowDown: { right: 0, bottom: -ARROW_STEP },
};

/** `null` for a missing or malformed value; never defaults, so a caller can tell "nothing
 * usable here" apart from "start from (20, 176)" and choose which one applies. */
function tryParsePosition(saved: string | null | undefined): Position | null {
  const match = saved ? SAVED_PATTERN.exec(saved) : null;
  const right = match?.[1];
  const bottom = match?.[2];
  if (right === undefined || bottom === undefined) return null;
  return { right: Number(right), bottom: Number(bottom) };
}

function parseSaved(saved: string | null | undefined): Position {
  return tryParsePosition(saved) ?? DEFAULT_POSITION;
}

/** Keeps the whole `size` px circle at least `MIN_INSET` px inside the current window. */
function clampPosition(position: Position, size: number, viewport = readViewport()): Position {
  const maxRight = Math.max(MIN_INSET, viewport.width - size - MIN_INSET);
  const maxBottom = Math.max(MIN_INSET, viewport.height - size - MIN_INSET);
  return {
    right: clampResize(position.right, MIN_INSET, maxRight),
    bottom: clampResize(position.bottom, MIN_INSET, maxBottom),
  };
}

// The launcher moves into the header when its panel fills the window. Both use the
// same local pixels. A fractional right or bottom would be refused by the settings save.
function readViewport() {
  const scale = rootScale();
  const width = Math.floor(window.innerWidth / scale);
  const height = Math.floor(window.innerHeight / scale);
  return { width, height, compact: width < 560 || height < 480 };
}

export function useLauncherViewport() {
  const [viewport, setViewport] = useState(readViewport);
  useEffect(() => {
    function onResize(): void {
      const next = readViewport();
      setViewport((current) =>
        next.width === current.width && next.height === current.height ? current : next,
      );
    }
    window.addEventListener("resize", onResize);
    const stopScale = subscribeRootScale(onResize);
    onResize();
    return () => {
      window.removeEventListener("resize", onResize);
      stopScale();
    };
  }, []);
  return viewport;
}

interface Drag {
  pointerId: number;
  startX: number;
  startY: number;
  startPosition: Position;
  preferred: Position;
  moved: boolean;
}

export function useLauncherPosition({
  saved,
  writable,
  onSave,
  size = 60,
}: UseLauncherPositionOptions): UseLauncherPositionResult {
  const viewport = useLauncherViewport();
  const [preferred, setPosition] = useState<Position>(() => parseSaved(saved));
  // Shrinking the window must not replace the user's floating position.
  const position = clampPosition(preferred, size, viewport);
  const [dragging, setDragging] = useState(false);

  // Mirrors the latest writable/onSave for the debounce timer below, which fires after this
  // render (and any number of later ones) have come and gone.
  const writableRef = useRef(writable);
  writableRef.current = writable;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const savedRef = useRef(saved);
  savedRef.current = saved;

  const dragRef = useRef<Drag | null>(null);
  const endedDragRef = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Several moves can finish before settings echoes the first one. Bound the queue in
  // case a failed write or a coalesced update never echoes.
  const pendingSaves = useRef<string[]>([]);
  // False only for the very first run of the adoption effect: the lazy `useState` above already
  // adopted `saved` for the mount itself, so that first run must not redo (or second-guess) it.
  const mountedRef = useRef(false);

  function clearSaveTimer(): void {
    if (saveTimer.current === null) return;
    clearTimeout(saveTimer.current);
    saveTimer.current = null;
  }

  // Checked only at fire time, not here: `writable` can still change during the debounce
  // window, and the moment that matters is the one where `onSave` would actually run.
  function scheduleSave(next: Position): void {
    clearSaveTimer();
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      if (!writableRef.current) return;
      const value = `${next.right},${next.bottom}`;
      // A save that changes nothing never comes back as an echo.
      if (value !== savedRef.current || pendingSaves.current.length > 0) {
        pendingSaves.current = [...pendingSaves.current, value].slice(-8);
      }
      onSaveRef.current(value);
    }, SAVE_DEBOUNCE_MS);
  }

  /** A real move: updates the visible position and (re)starts the save debounce. */
  function commit(next: Position): void {
    setPosition(next);
    scheduleSave(next);
  }

  useEffect(() => {
    return () => {
      if (saveTimer.current !== null) clearTimeout(saveTimer.current);
    };
  }, []);

  // Adopts a `saved` that changes after mount (settings finishing their load, or another window
  // saving) — see the module doc above for the three exceptions.
  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    const parsed = tryParsePosition(saved);
    if (!parsed) return;
    const echo = pendingSaves.current.indexOf(saved ?? "");
    if (echo !== -1) {
      pendingSaves.current.splice(0, echo + 1);
      return;
    }
    if (dragRef.current) return;
    pendingSaves.current = [];
    setPosition(parsed);
  }, [saved]);

  function onPointerDown(event: PointerEvent<HTMLButtonElement>): void {
    if (event.button !== 0 || !event.isPrimary || dragRef.current) return;
    endedDragRef.current = false;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startPosition: position,
      preferred,
      moved: false,
    };
  }

  function dragPosition(drag: Drag, event: PointerEvent<HTMLButtonElement>): Position | null {
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return null;
    // The pointer travels in window pixels; the position is in the page's scaled pixels.
    const scale = rootScale();
    return clampPosition(
      {
        right: drag.startPosition.right - dx / scale,
        bottom: drag.startPosition.bottom - dy / scale,
      },
      size,
    );
  }

  function onPointerMove(event: PointerEvent<HTMLButtonElement>): void {
    const drag = dragRef.current;
    if (!drag || !event.isPrimary || drag.pointerId !== event.pointerId) return;
    const next = dragPosition(drag, event);
    if (!next) return;
    drag.moved = true;
    setDragging(true);
    setPosition(next);
  }

  function onPointerUp(event: PointerEvent<HTMLButtonElement>): void {
    const drag = dragRef.current;
    if (!drag || !event.isPrimary || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    const next = dragPosition(drag, event);
    if (next) {
      endedDragRef.current = true;
      setDragging(false);
      commit(next);
    }
  }

  function onPointerCancel(event: PointerEvent<HTMLButtonElement>): void {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (drag.moved) {
      setPosition(drag.preferred);
      setDragging(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" || event.key === " ") endedDragRef.current = false;
    if (event.ctrlKey || event.metaKey) return;
    if (event.key === "Home") {
      event.preventDefault();
      commit(clampPosition(DEFAULT_POSITION, size));
      return;
    }
    const delta = event.altKey ? ARROW_DELTAS[event.key] : undefined;
    if (!delta) return;
    event.preventDefault();
    commit(
      clampPosition(
        { right: position.right + delta.right, bottom: position.bottom + delta.bottom },
        size,
      ),
    );
  }

  function endedDrag(): boolean {
    const was = endedDragRef.current;
    endedDragRef.current = false;
    return was;
  }

  return {
    right: position.right,
    bottom: position.bottom,
    compact: viewport.compact,
    dragging,
    bind: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onKeyDown },
    endedDrag,
  };
}
