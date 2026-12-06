/**
 * The chat's outline: one row per turn that has a prompt. App re-renders on every streamed token,
 * so a finished turn is scanned once and remembered by its object identity; only the running
 * turn's rows are walked per call. Pure: no React, no clock, no markup (the prompt is cut to one
 * line here and drawn as a text node later).
 */
import { cutLine } from "./liveNow";
import { changedFile } from "./sources";
import { rejoinPrompt, type SessionView, type ToolRowView, type Turn } from "./view";

export interface OutlineRow {
  turnId: string;
  at: string;
  text: string;
  changed: boolean;
  asked: boolean;
  live: boolean;
}

export interface ChatOutline {
  rows: readonly OutlineRow[];
  olderNotLoaded: boolean;
}

const ASK_TOOLS = new Set(["AskUserQuestion", "ExitPlanMode"]);

/** The first non-blank line of the prompt (with its slash command), cut to one line. */
function firstLine(user: NonNullable<Turn["user"]>): string {
  const line = rejoinPrompt(user)
    .split(/\r?\n/)
    .find((part) => part.trim() !== "");
  return cutLine(line ?? "");
}

function rowOf(turn: Turn): OutlineRow | null {
  const user = turn.user;
  if (!user) return null;
  let changed = false;
  let asked = turn.asked === true;
  const look = (row: ToolRowView) => {
    if (changedFile(row)) changed = true;
    if (ASK_TOOLS.has(row.tool)) asked = true;
  };
  // Both marks can only be set by a row, so stop walking once both are.
  for (const block of turn.blocks) {
    if (changed && asked) break;
    if (block.kind === "tools") block.rows.forEach(look);
    else if (block.kind === "routing") block.tools.forEach(look);
  }
  return {
    turnId: turn.id,
    at: user.at,
    text: firstLine(user),
    changed,
    asked,
    live: turn.status === "running" && !turn.history,
  };
}

/** Finished turns only: a running turn changes under the same id on each token, so it is never
 * remembered. */
const turnRows = new WeakMap<Turn, OutlineRow | null>();
const outlines = new WeakMap<readonly Turn[], { cursor: boolean; outline: ChatOutline }>();

export function chatOutline(view: SessionView): ChatOutline {
  const olderNotLoaded = typeof view.historyCursor === "string";
  const cached = outlines.get(view.turns);
  if (cached && cached.cursor === olderNotLoaded) return cached.outline;
  const rows: OutlineRow[] = [];
  for (const turn of view.turns) {
    let row: OutlineRow | null | undefined;
    if (turn.status === "running") {
      row = rowOf(turn);
    } else {
      row = turnRows.get(turn);
      if (row === undefined) {
        row = rowOf(turn);
        turnRows.set(turn, row);
      }
    }
    if (row) rows.push(row);
  }
  const outline: ChatOutline = { rows, olderNotLoaded };
  outlines.set(view.turns, { cursor: olderNotLoaded, outline });
  return outline;
}
