import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AppSnapshot } from "../../state/store";
import type { SessionView } from "../../state/view";

export interface TestWait {
  marked: boolean;
  toggle: () => void;
}

type Mark = [sessionId: string, generation: string, turnId: string | null];
const STORAGE_KEY = "viki.testWaits";
const MAX_WAIT_MARKS = 1024;

function validId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

function readMarks() {
  const marks = new Map<string, Mark>();
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    // Three 256-character IDs per entry, even if every character was JSON escaped.
    if (!raw || raw.length > MAX_WAIT_MARKS * 5 * 1024) return marks;
    const values: unknown = JSON.parse(raw);
    if (!Array.isArray(values) || values.length > MAX_WAIT_MARKS) return marks;
    for (const value of values) {
      if (!Array.isArray(value) || value.length !== 3) continue;
      const [id, generation, turn] = value;
      if (validId(id) && validId(generation) && (turn === null || validId(turn)))
        marks.set(id, [id, generation, turn]);
    }
  } catch {}
  return marks;
}

function liveTurnId(view: SessionView) {
  const last = view.turns.at(-1);
  return last?.history ? null : (last?.id ?? null);
}

function current(app: AppSnapshot, id: string): Mark | undefined {
  const view = app.sessions[id];
  if (
    app.status !== "open" ||
    !view?.synced ||
    view.closed ||
    view.blocked ||
    view.openRefused ||
    !validId(id) ||
    !validId(view.generation)
  )
    return;
  const turn = liveTurnId(view);
  if (turn === null || validId(turn)) return [id, view.generation, turn];
}

/** A window-local reminder. The left sidebar offers it only on otherwise idle rows. */
export function useTestWaits(app: AppSnapshot): (sessionId: string) => TestWait | undefined {
  const [marks, setMarks] = useState(readMarks);
  const latest = useRef(app);
  useLayoutEffect(() => {
    const previous = latest.current;
    latest.current = app;
    let kept: Map<string, Mark> | undefined;
    for (const [id, generation, turn] of marks.values()) {
      const view = app.sessions[id];
      const removed = !view && app.status === "open" && previous.sessions[id] !== undefined;
      if (
        removed ||
        view?.closed ||
        (view?.generation && view.generation !== generation) ||
        (view?.synced && liveTurnId(view) !== turn)
      ) {
        kept ??= new Map(marks);
        kept.delete(id);
      }
    }
    if (kept) setMarks(kept);
  }, [app, marks]);

  const saved = useRef(marks);
  useEffect(() => {
    if (marks === saved.current) return;
    saved.current = marks;
    try {
      if (marks.size) sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...marks.values()]));
      else sessionStorage.removeItem(STORAGE_KEY);
    } catch {}
  }, [marks]);

  return (id) => {
    const mark = current(app, id);
    if (!mark) return;
    const stored = marks.get(id);
    return {
      marked: stored?.[1] === mark[1] && stored[2] === mark[2],
      toggle() {
        const snapshot = latest.current;
        const now = current(snapshot, id);
        if (!now || now[1] !== mark[1] || now[2] !== mark[2]) return;
        setMarks((before) => {
          const next = new Map(before);
          if (next.delete(id)) return next;
          if (next.size >= MAX_WAIT_MARKS) {
            const unheld = [...next.keys()].find((sid) => !snapshot.sessions[sid]);
            if (!unheld) return before;
            next.delete(unheld);
          }
          return next.set(id, mark);
        });
      },
    };
  };
}
