// Row rules for the "Written by <Bot>" section. The input type is structural so this file
// stays independent of the wire types in clients/messaging/botsApi.ts.
export interface WrittenRow {
  place: "vault" | "folder" | "outside";
  path: string;
  folder: string | null;
  at: string;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function dayKey(time: number): string {
  const date = new Date(time);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// Rows keep their order (the server sends newest first); a new group starts whenever the
// local day changes, so equal days that are not adjacent are never merged out of order.
export function writtenDays<T extends WrittenRow>(
  rows: readonly T[],
  nowMs: number,
): { label: string; rows: T[] }[] {
  const today = dayKey(nowMs);
  const earlier = new Date(nowMs);
  earlier.setDate(earlier.getDate() - 1);
  const yesterday = dayKey(earlier.getTime());
  const groups: { key: string; label: string; rows: T[] }[] = [];
  for (const row of rows) {
    const key = dayKey(Date.parse(row.at));
    const last = groups[groups.length - 1];
    if (last?.key === key) {
      last.rows.push(row);
      continue;
    }
    const label = key === today ? "Today" : key === yesterday ? "Yesterday" : key;
    groups.push({ key, label, rows: [row] });
  }
  return groups.map(({ label, rows: members }) => ({ label, rows: members }));
}

export function writtenLabel(row: WrittenRow): { name: string; folder: string } {
  const cut =
    row.place === "outside"
      ? Math.max(row.path.lastIndexOf("/"), row.path.lastIndexOf("\\"))
      : row.path.lastIndexOf("/");
  const name = row.path.slice(cut + 1);
  const rest = cut < 0 ? "" : row.path.slice(0, cut);
  if (row.place === "folder" && row.folder) {
    return { name, folder: rest ? `${row.folder}/${rest}` : row.folder };
  }
  return { name, folder: rest };
}

export function writtenTime(at: string): string {
  const date = new Date(Date.parse(at));
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
