/**
 * `useStartKeys`: hashes the card texts a runner needs keys for, and derives the keyed session id
 * of each (`cardStarts.keyedSession`). Both are done once per text and per attempt, never twice
 * while one is pending, and a render follows each result. Moved out of `CardStartRunner.tsx`
 * unchanged so the start runner and the heal runner share one hasher.
 *
 * `texts` is every text to SHA-256 (`cardChecks.reviewKey`); `sessionFor` names the cards whose
 * keyed session to derive, each with the text its key hashes. `hashes` maps a text to its hash;
 * `derived` maps `attemptId(workspaceId, ref, key)` to the keyed session. Nothing is set after the
 * component unmounts.
 */
import { useEffect, useRef, useState } from "react";
import { reviewKey } from "./cardChecks";
import { attemptId, keyedSession } from "./cardStarts";

/** A card whose keyed session to derive, and the text its key hashes. */
export interface SessionFor {
  ref: string;
  text: string;
}

export function useStartKeys(
  workspaceId: string,
  texts: ReadonlySet<string>,
  sessionFor: readonly SessionFor[],
): { hashes: ReadonlyMap<string, string>; derived: ReadonlyMap<string, string> } {
  // SHA-256 of each text, and the keyed session of each attempt id; each is derived once
  // (`hashing` and `deriving` hold the ones in flight).
  const [hashes, setHashes] = useState<ReadonlyMap<string, string>>(new Map());
  const [derived, setDerived] = useState<ReadonlyMap<string, string>>(new Map());
  const hashing = useRef(new Set<string>());
  const deriving = useRef(new Set<string>());
  const signalRef = useRef<AbortSignal | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    signalRef.current = controller.signal;
    return () => controller.abort();
  }, []);

  // One hash per text and one derived session per attempt not cached or pending yet.
  useEffect(() => {
    for (const text of texts) {
      if (hashes.has(text) || hashing.current.has(text)) continue;
      hashing.current.add(text);
      void reviewKey(text).then(
        (key) => {
          hashing.current.delete(text);
          if (signalRef.current?.aborted === false)
            setHashes((prev) => (prev.has(text) ? prev : new Map(prev).set(text, key)));
        },
        () => {
          hashing.current.delete(text);
        },
      );
    }
    for (const { ref, text } of sessionFor) {
      const key = hashes.get(text);
      if (key === undefined) continue;
      const id = attemptId(workspaceId, ref, key);
      if (derived.has(id) || deriving.current.has(id)) continue;
      deriving.current.add(id);
      void keyedSession(workspaceId, ref, key).then(
        (session) => {
          deriving.current.delete(id);
          if (signalRef.current?.aborted === false)
            setDerived((prev) => (prev.has(id) ? prev : new Map(prev).set(id, session)));
        },
        () => {
          deriving.current.delete(id);
        },
      );
    }
  });

  return { hashes, derived };
}
