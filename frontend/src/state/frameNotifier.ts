import type { StoreNotifier } from "./store";

/** About one screen frame: delta commits that land within it reach the listeners together. */
export const FRAME_MS = 16;

/** The browser calls the notifier needs, so a test can stand in for them. */
export interface FrameNotifierEnv {
  setTimer(cb: () => void, ms: number): number;
  clearTimer(handle: number): void;
  hidden(): boolean;
  onVisibilityChange(listener: () => void): () => void;
}

export function browserFrameEnv(): FrameNotifierEnv {
  return {
    setTimer: (cb, ms) => window.setTimeout(cb, ms),
    clearTimer: (handle) => window.clearTimeout(handle),
    hidden: () => document.hidden,
    onVisibilityChange: (listener) => {
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
  };
}

/**
 * One notifier per store. A delta commit waits up to `FRAME_MS`, so the deltas that land
 * meanwhile reach the listeners in one update. Any other commit, or a hidden window, notifies at
 * once. A timer rather than an animation frame: the render then runs outside the frame callback,
 * and in a measurement of the whole App it cost a third of the script time.
 */
export function createFrameNotifier(env: FrameNotifierEnv): StoreNotifier {
  let pending: (() => void) | null = null;
  let timer: number | null = null;

  function cancel(): void {
    if (timer !== null) env.clearTimer(timer);
    timer = null;
  }
  function flush(): void {
    const notify = pending;
    pending = null;
    cancel();
    notify?.();
  }
  env.onVisibilityChange(() => {
    if (env.hidden()) flush();
  });

  return {
    schedule(notify, delta) {
      if (!delta || env.hidden()) {
        pending = null;
        cancel();
        notify();
        return;
      }
      pending = notify;
      if (timer !== null) return;
      timer = env.setTimer(flush, FRAME_MS);
    },
  };
}
