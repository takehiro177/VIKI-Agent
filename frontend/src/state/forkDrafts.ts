import { useState } from "react";

/** Editor contents belong to the draft store. Only one source shows its fork box at a time. */
export interface ForkState {
  editors: ReadonlyMap<string, string>;
  armed: string | null;
}

export function useForkDrafts() {
  return useState<ForkState>(() => ({ editors: new Map(), armed: null }));
}

export function armFork(state: ForkState, source: string, mint: () => string) {
  const existing = state.editors.get(source);
  const editorId = existing ?? mint();
  const editors =
    existing === undefined ? new Map(state.editors).set(source, editorId) : state.editors;
  return { state: { editors, armed: source }, editorId, minted: existing === undefined };
}

export function disarm(state: ForkState): ForkState {
  return state.armed === null ? state : { ...state, armed: null };
}

export function sent(state: ForkState, source: string): ForkState {
  const editors = new Map(state.editors);
  editors.delete(source);
  // A delayed target can arrive while the user is typing in a different fork.
  return { editors, armed: state.armed === source ? null : state.armed };
}

export function showSource(
  state: ForkState,
  source: string,
  hasContent: (editorId: string) => boolean,
): ForkState {
  const editor = state.editors.get(source);
  if (editor === undefined) return disarm(state);
  if (hasContent(editor)) return { ...state, armed: source };
  return sent(disarm(state), source);
}

export function prune(state: ForkState, hasContent: (editorId: string) => boolean): ForkState {
  const editors = new Map(state.editors);
  for (const [source, id] of editors) {
    if (!hasContent(id)) editors.delete(source);
  }
  const armed = state.armed !== null && editors.has(state.armed) ? state.armed : null;
  return { editors, armed };
}
