/** The App-level avatar object-URL cache: one fetch per distinct `(id, size)`,
 * shared by every holder and revoked once the last one releases. A failed fetch is tried again for
 * the next holder that asks. A release that lands before the
 * fetch settles still revokes the URL when it later arrives, so a fast unmount never leaks one. */
import { useCallback, useSyncExternalStore } from "react";
import type { AvatarSize, AvatarsApi } from "../../clients/media/avatarsApi";

const SIZES: readonly AvatarSize[] = [24, 32, 64, 128, 256];

export interface AvatarUrls {
  acquire(id: string, size: AvatarSize, onChange: () => void): () => void;
  get(id: string, size: AvatarSize): string | null | "failed";
  dispose(): void;
}

interface Entry {
  holders: number;
  controller: AbortController;
  state: string | null | "failed";
  loading: boolean;
  listeners: Set<() => void>;
  /** Set once the entry is removed (last release or dispose): a fetch that resolves after this
   * revokes its own URL instead of publishing it. */
  cancelled: boolean;
}

function notify(entry: Entry): void {
  for (const listener of entry.listeners) listener();
}

function revokeIfLoaded(state: Entry["state"]): void {
  if (typeof state === "string" && state !== "failed") URL.revokeObjectURL(state);
}

export function createAvatarUrls(api: Pick<AvatarsApi, "variant">): AvatarUrls {
  const entries = new Map<string, Entry>();

  function load(entry: Entry, id: string, size: AvatarSize): void {
    entry.loading = true;
    void api.variant(id, size, entry.controller.signal).then(
      (blob) => {
        const url = URL.createObjectURL(blob);
        if (entry.cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        entry.loading = false;
        entry.state = url;
        notify(entry);
      },
      () => {
        if (entry.cancelled) return;
        entry.loading = false;
        entry.state = "failed";
        notify(entry);
      },
    );
  }

  function acquire(id: string, size: AvatarSize, onChange: () => void): () => void {
    const key = `${id}:${size}`;
    let entry = entries.get(key);
    if (!entry) {
      entry = {
        holders: 0,
        controller: new AbortController(),
        state: null,
        loading: false,
        listeners: new Set(),
        cancelled: false,
      };
      entries.set(key, entry);
      load(entry, id, size);
    } else if (entry.state === "failed" && !entry.loading) load(entry, id, size);
    entry.holders += 1;
    entry.listeners.add(onChange);
    return () => {
      entry.listeners.delete(onChange);
      entry.holders -= 1;
      if (entry.holders <= 0) {
        entries.delete(key);
        entry.cancelled = true;
        entry.controller.abort();
        revokeIfLoaded(entry.state);
      }
    };
  }

  function get(id: string, size: AvatarSize): string | null | "failed" {
    return entries.get(`${id}:${size}`)?.state ?? null;
  }

  function dispose(): void {
    for (const entry of entries.values()) {
      entry.cancelled = true;
      entry.controller.abort();
      revokeIfLoaded(entry.state);
    }
    entries.clear();
  }

  return { acquire, get, dispose };
}

/** Acquires `(id, size)` for the component's lifetime, releasing on every change and on unmount.
 * The store hook reads the cache again once it has acquired: a picture that arrived between this
 * component's render and its effect notified only the holders of that moment. */
export function useAvatarUrl(
  urls: AvatarUrls | null,
  id: string | null,
  size: AvatarSize,
): string | null {
  const subscribe = useCallback(
    (onChange: () => void) => (urls && id ? urls.acquire(id, size, onChange) : () => {}),
    [urls, id, size],
  );
  const value = useSyncExternalStore(subscribe, () => (urls && id ? urls.get(id, size) : null));
  return typeof value === "string" && value !== "failed" ? value : null;
}

/** The smallest served size at least `px`, else the largest (256). */
export function variantFor(px: number): AvatarSize {
  for (const size of SIZES) if (size >= px) return size;
  return 256;
}
