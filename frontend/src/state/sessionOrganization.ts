import type { SessionColor, SessionMetadata } from "../clients/conversations/sessionMetadataApi";
import type { SessionRow } from "../protocol";
import { groupSessions, rowTitle, titleIsPrompt } from "./rows";
import { rejoinPrompt, type SessionView, type Turn } from "./view";

/** Pinned tabs first, then the rest; each group keeps its order in `ids`. */
export function orderTabs(ids: readonly string[], pinned: Iterable<string>): string[] {
  const pins = new Set(pinned);
  return [...ids.filter((id) => pins.has(id)), ...ids.filter((id) => !pins.has(id))];
}

/** Swap a tab with its neighbour inside its own group (pinned or not). */
export function moveTab(
  ids: readonly string[],
  id: string,
  delta: -1 | 1,
  pinned: Iterable<string>,
): string[] {
  const pins = new Set(pinned);
  const group = pins.has(id);
  const slots = ids.flatMap((item, index) => (pins.has(item) === group ? [index] : []));
  const at = slots.findIndex((index) => ids[index] === id);
  const from = slots[at];
  const to = slots[at + delta];
  const next = [...ids];
  if (at < 0 || from === undefined || to === undefined) return next;
  next[from] = ids[to] as string;
  next[to] = id;
  return next;
}

/** Move a tab before `beforeId` (null: to the end of its group), within its own group only. */
export function moveTabTo(
  ids: readonly string[],
  id: string,
  beforeId: string | null,
  pinned: Iterable<string>,
): string[] {
  const pins = new Set(pinned);
  const group = pins.has(id);
  const rest = ids.filter((item) => item !== id);
  if (rest.length === ids.length) return [...ids];
  let at: number;
  if (beforeId === null) {
    const last = rest.findLastIndex((item) => pins.has(item) === group);
    at = last >= 0 ? last + 1 : group ? 0 : rest.length;
  } else {
    at = rest.indexOf(beforeId);
    if (at < 0 || pins.has(beforeId) !== group) return [...ids];
  }
  rest.splice(at, 0, id);
  return rest;
}

/** The chat's first message, null while this window cannot tell which one that is. */
function firstMessage(view: SessionView | undefined): Turn["user"] {
  // The first message of a tail page can be a follow-up. Wait for the actual start.
  if (
    !view ||
    view.historyCursor ||
    view.historyError ||
    (view.historyCursor !== null && (view.truncated || view.info?.resumed))
  )
    return null;
  const first = view.turns.find((turn) => turn.user?.text.trim() || turn.user?.command);
  // History only covers turns before this actor. Its empty final page cannot
  // recover earlier live turns already discarded from a truncated snapshot.
  if (view.truncated && !first?.history) return null;
  return first?.user ?? null;
}

const PLACEHOLDERS = new Set(["", "Codex chat", "Untitled session"]);
const named = (row: SessionRow): boolean => !PLACEHOLDERS.has(row.title);

/** A temporary display label while the native title is unavailable. Only read messages
 * the window already holds. Leave the catalog and presence report untouched. */
export function codexTaskTitle(row: SessionRow | undefined, view: SessionView | undefined): string {
  if ((view?.provider ?? view?.info?.provider ?? row?.provider) !== "codex") return "";
  if (row && named(row)) return "";
  const user = row?.first_prompt ? null : firstMessage(view);
  const text = row?.first_prompt || (user ? rejoinPrompt(user) : "");
  // Mirror the catalog's one-line, 80-code-point prompt titles. Omit quoted context.
  const prompt =
    text
      .slice(0, 512)
      .split(
        /\[VIKI conversation context v1\]|Selected projects for this conversation:|\[vault excerpt\]|\[voice\] Start your final reply/u,
        1,
      )[0] ?? "";
  const points = Array.from(prompt.trim().replace(/\s+/gu, " "));
  return points.length > 80 ? `${points.slice(0, 79).join("")}…` : points.join("");
}

/** What a chat is called while the list has no name of its own for it: a handed-over chat's card
 * title, else its task. The list's name is that same title, or the one the user gave since. */
export function taskTitle(row: SessionRow | undefined, view: SessionView | undefined): string {
  const listed = row && named(row) && !titleIsPrompt(row);
  const card = listed ? "" : firstMessage(view)?.fromTitle;
  return card || codexTaskTitle(row, view);
}

export function sessionLabel(
  id: string,
  rows: readonly SessionRow[],
  metadata: readonly SessionMetadata[],
  view?: SessionView,
  /** For a chat nothing here names: a handed-over one's card has its title. */
  unnamed = "Untitled session",
): string {
  const title = metadata.find((item) => item.session_id === id)?.title;
  const row = rows.find((item) => item.session_id === id);
  return title || taskTitle(row, view) || (row ? rowTitle(row) : unnamed);
}

/** A label this app still holds for a session the current listing no longer has. */
export interface MissingRecord {
  session_id: string;
  title: string;
  pinned: boolean;
  archived: boolean;
  revision: number | null;
  unread?: boolean;
  color?: SessionColor | null;
}

/** Labels (pinned, titled, archived, unread or colored) absent from a *complete* listing and
 * not held open. Empty until the listing and the labels are both known, so a session merely not
 * loaded yet is never reported missing. */
export function missingRecords(input: {
  rows: readonly SessionRow[];
  metadata: readonly SessionMetadata[];
  held: ReadonlySet<string>;
  complete: boolean;
}): MissingRecord[] {
  if (!input.complete) return [];
  const rowIds = new Set(input.rows.map((row) => row.session_id));
  const byId = new Map(input.metadata.map((item) => [item.session_id, item]));
  const candidates = new Set<string>();
  for (const item of input.metadata)
    if (item.pinned || item.title || item.archived || item.unread || item.color)
      candidates.add(item.session_id);
  const records: MissingRecord[] = [];
  for (const sessionId of candidates) {
    if (rowIds.has(sessionId) || input.held.has(sessionId)) continue;
    const label = byId.get(sessionId);
    records.push({
      session_id: sessionId,
      title: label?.title ?? "",
      pinned: label?.pinned ?? false,
      archived: label?.archived ?? false,
      revision: label?.revision ?? null,
      ...(label?.unread !== undefined ? { unread: label.unread } : {}),
      ...(label?.color !== undefined ? { color: label.color } : {}),
    });
  }
  records.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return a.session_id < b.session_id ? -1 : a.session_id > b.session_id ? 1 : 0;
  });
  return records;
}

/** A label that holds nothing the user wrote: just the Archive mark, with no title, pin, color
 * or unread flag of its own. Safe for the app to delete quietly once its transcript is gone. */
export function isArchiveOnly(
  label: Pick<SessionMetadata, "archived" | "title" | "pinned" | "unread" | "color">,
): boolean {
  return label.archived && !label.title && !label.pinned && !label.unread && !label.color;
}

export function organizedSessions(
  rows: readonly SessionRow[],
  metadata: readonly SessionMetadata[],
  now: number,
  archived: boolean,
) {
  const byId = new Map(metadata.map((item) => [item.session_id, item]));
  const shown = rows
    .filter((row) => Boolean(byId.get(row.session_id)?.archived) === archived)
    .map((row) => ({ ...row, title: byId.get(row.session_id)?.title || row.title }));
  const pinned = shown.filter((row) => byId.get(row.session_id)?.pinned);
  const grouped = groupSessions(
    shown.filter((row) => !byId.get(row.session_id)?.pinned),
    now,
  );
  if (pinned.length) grouped.groups.unshift({ label: "Pinned", rows: pinned });
  return grouped;
}
