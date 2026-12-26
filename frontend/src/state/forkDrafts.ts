import { useState } from "react";

/** Editor contents belong to the draft store. Only one source shows its fork box at a time. */
export interface ForkState {
  editors: ReadonlyMap<string, string>;
  armed: string | null;
  /** Sources whose fork was cancelled: opening one must not arm it again. */
  cancelled?: ReadonlySet<string>;
}

export function useForkDrafts() {
  return useState<ForkState>(() => ({ editors: new Map(), armed: null }));
}

export function armFork(state: ForkState, source: string, mint: () => string) {
  const existing = state.editors.get(source);
  const editorId = existing ?? mint();
  const editors =
    existing === undefined ? new Map(state.editors).set(source, editorId) : state.editors;
  const next: ForkState = { ...state, editors, armed: source };
  if (state.cancelled?.has(source)) {
    next.cancelled = new Set([...state.cancelled].filter((id) => id !== source));
  }
  return { state: next, editorId, minted: existing === undefined };
}

/** Unlike `disarm`, which only hides the fork box until its source is opened again. */
export function cancel(state: ForkState, source: string): ForkState {
  return { ...state, armed: null, cancelled: new Set(state.cancelled).add(source) };
}

export function disarm(state: ForkState): ForkState {
  return state.armed === null ? state : { ...state, armed: null };
}

export function sent(state: ForkState, source: string): ForkState {
  const editors = new Map(state.editors);
  editors.delete(source);
  // A delayed target can arrive while the user is typing in a different fork.
  return { ...state, editors, armed: state.armed === source ? null : state.armed };
}

export function showSource(
  state: ForkState,
  source: string,
  hasContent: (editorId: string) => boolean,
): ForkState {
  const editor = state.editors.get(source);
  if (editor === undefined || state.cancelled?.has(source)) return disarm(state);
  if (hasContent(editor)) return { ...state, armed: source };
  return sent(disarm(state), source);
}

export function prune(state: ForkState, hasContent: (editorId: string) => boolean): ForkState {
  const editors = new Map(state.editors);
  for (const [source, id] of editors) {
    if (!hasContent(id)) editors.delete(source);
  }
  const armed = state.armed !== null && editors.has(state.armed) ? state.armed : null;
  return { ...state, editors, armed };
}
