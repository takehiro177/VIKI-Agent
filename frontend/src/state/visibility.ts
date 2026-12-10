/**
 * Timers that rest while the window is hidden.
 *
 * A hidden window's polls are wasted work: nobody sees the result. These helpers skip them and
 * make one catch-up call when the window shows again, so the view is fresh the moment it is seen.
 * Both the clock and the visibility source are injectable, so tests drive them without a browser.
 */

/** Where "is the window hidden" comes from, and how to hear it change. */
export interface VisibilityProbe {
  hidden(): boolean;
  /** Listen for visibility changes; the returned function removes the listener. */
  onChange(listener: () => void): () => void;
}

/** The real document: `document.hidden` and the `visibilitychange` event. */
export const documentVisibility: VisibilityProbe = {
  hidden: () => document.hidden,
  onChange(listener) {
    document.addEventListener("visibilitychange", listener);
    return () => document.removeEventListener("visibilitychange", listener);
  },
};

/** The timer functions these helpers use, injectable for tests. */
export interface PollTimers {
  setTimeout(cb: () => void, ms: number): number;
  clearTimeout(handle: number): void;
  setInterval(cb: () => void, ms: number): number;
  clearInterval(handle: number): void;
}

/** The window's timers, looked up at call time so vitest fake timers apply. */
export const windowPollTimers: PollTimers = {
  setTimeout: (cb, ms) => window.setTimeout(cb, ms),
  clearTimeout: (handle) => window.clearTimeout(handle),
  setInterval: (cb, ms) => window.setInterval(cb, ms),
  clearInterval: (handle) => window.clearInterval(handle),
};

interface VisibleTimerOptions {
  timers?: PollTimers;
  visibility?: VisibilityProbe;
}

/**
 * Run `callback` once, `ms` from now. If the timer comes due while the window is hidden, wait
 * and run it once at the first change that finds the window visible. Returns an idempotent
 * cancel that clears the timer and any listener; nothing runs after it.
 */
export function visibleTimeout(
  callback: () => void,
  ms: number,
  options: VisibleTimerOptions = {},
): () => void {
  const timers = options.timers ?? windowPollTimers;
  const visibility = options.visibility ?? documentVisibility;
  let stopListening: (() => void) | null = null;
  let cancelled = false;
  const handle = timers.setTimeout(() => {
    if (cancelled) return;
    if (!visibility.hidden()) {
      callback();
      return;
    }
    stopListening = visibility.onChange(() => {
      if (cancelled || visibility.hidden()) return;
      stopListening?.();
      stopListening = null;
      cancelled = true;
      callback();
    });
  }, ms);
  return () => {
    cancelled = true;
    timers.clearTimeout(handle);
    stopListening?.();
    stopListening = null;
  };
}

/**
 * Call `callback` every `ms` while the window is visible. A tick while hidden is skipped and
 * remembered; the first change that finds the window visible runs `callback` once to catch up
 * (only if a tick was skipped). Returns an idempotent cancel that clears the interval and the
 * listener.
 */
export function visibleInterval(
  callback: () => void,
  ms: number,
  options: VisibleTimerOptions = {},
): () => void {
  const timers = options.timers ?? windowPollTimers;
  const visibility = options.visibility ?? documentVisibility;
  let skipped = false;
  const handle = timers.setInterval(() => {
    if (visibility.hidden()) skipped = true;
    else callback();
  }, ms);
  const stopListening = visibility.onChange(() => {
    if (visibility.hidden() || !skipped) return;
    skipped = false;
    callback();
  });
  let cancelled = false;
  return () => {
    if (cancelled) return;
    cancelled = true;
    timers.clearInterval(handle);
    stopListening();
  };
}
