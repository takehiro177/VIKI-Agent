/** Per-Bot MCP switches: which MCP servers the owner turned off for one Bot, stored under
 * BOT_MCP_OFF_KEY so every window of the app agrees, and enforced by the server's tool gate. The
 * map's key is the Bot's id (`BotRow.bot_id`), never the profile id: two Bots can share one
 * profile and each has its own switches. Pure helpers only: a caller wires the settings patch.
 * The limits below are the server's (`app/settings.py` `_bot_mcp_off_map`); its gate is what
 * fails closed, so reading here drops what it would refuse and never throws. */

export const BOT_MCP_OFF_KEY = "bots.mcp_off";

/** What one Bot has switched off: every server from the owner's Claude Code (`all`) and the
 * named servers. */
export type BotMcpOff = { all: boolean; off: readonly string[] };

const MAX_BOTS = 64;
const MAX_NAMES = 64;
const MAX_NAME_LENGTH = 256;
const MAX_TEXT_LENGTH = 16384;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CONTROL = /\p{Cc}/u;
const NONE: BotMcpOff = { all: false, off: [] };

export type BotMcpOffLimitReason = "bots" | "names" | "name" | "length";

/** A write the server would refuse; `reason` says which limit, so the UI can say why before a
 * round trip. */
export class BotMcpOffLimit extends Error {
  constructor(readonly reason: BotMcpOffLimitReason) {
    super(`The MCP switches pass a limit: ${reason}.`);
    this.name = "BotMcpOffLimit";
  }
}

/** Lengths count code points, as the server's do. */
function size(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

function validName(name: unknown): name is string {
  if (typeof name !== "string") return false;
  const length = size(name);
  return length >= 1 && length <= MAX_NAME_LENGTH && !CONTROL.test(name);
}

/** Code point order, which is the server's sort (plain `sort()` orders by UTF-16 unit). */
function byCodePoint(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  const common = Math.min(left.length, right.length);
  for (let index = 0; index < common; index += 1) {
    const difference =
      ((left[index] as string).codePointAt(0) ?? 0) -
      ((right[index] as string).codePointAt(0) ?? 0);
    if (difference !== 0) return difference;
  }
  return left.length - right.length;
}

function sortedUnique(names: readonly string[]): string[] {
  return [...new Set(names)].sort(byCodePoint);
}

/** The stored value, parsed back: an entry survives only with a canonical lower-case UUID key, the
 * exact keys `all` (boolean) and `off` (valid, unique-able names, within the limits). Anything
 * else drops that entry; a non-string, unparsable text, a non-object or an array is `{}`. */
export function parseBotMcpOff(value: unknown): Readonly<Record<string, BotMcpOff>> {
  if (typeof value !== "string") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  const map: Record<string, BotMcpOff> = {};
  for (const [botId, entry] of Object.entries(parsed as Record<string, unknown>)) {
    if (!UUID.test(botId) || typeof entry !== "object" || entry === null || Array.isArray(entry))
      continue;
    const record = entry as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length !== 2 || !("all" in record) || !("off" in record)) continue;
    const { all, off } = record;
    if (typeof all !== "boolean" || !Array.isArray(off) || off.length > MAX_NAMES) continue;
    if (!off.every(validName)) continue;
    map[botId] = { all, off: sortedUnique(off) };
  }
  return map;
}

/** One Bot's switches, or everything on when it has none stored. */
export function readBotMcpOff(map: Readonly<Record<string, BotMcpOff>>, botId: string): BotMcpOff {
  return map[botId] ?? NONE;
}

/** `entry` with the server `name` turned off or back on; names stay sorted and unique. */
export function withServerOff(entry: BotMcpOff, name: string, off: boolean): BotMcpOff {
  const rest = entry.off.filter((item) => item !== name);
  return { all: entry.all, off: sortedUnique(off ? [...rest, name] : rest) };
}

/** `map` with `botId` set to `next`, as the sorted-key, compact JSON text the server also writes
 * (names sorted and unique, non-ASCII kept as it is), so two windows agreeing on the map agree on
 * its text too. An entry that is all false with no names leaves the map. Throws BotMcpOffLimit
 * for what the server would refuse. */
export function withBotMcpOff(
  map: Readonly<Record<string, BotMcpOff>>,
  botId: string,
  next: BotMcpOff,
): string {
  const names = sortedUnique(next.off);
  if (names.length > MAX_NAMES) throw new BotMcpOffLimit("names");
  if (!names.every(validName)) throw new BotMcpOffLimit("name");
  const merged: Record<string, BotMcpOff> = { ...map };
  if (next.all || names.length > 0) merged[botId] = { all: next.all, off: names };
  else delete merged[botId];
  const keys = Object.keys(merged).sort(byCodePoint);
  if (keys.length > MAX_BOTS) throw new BotMcpOffLimit("bots");
  const sorted: Record<string, BotMcpOff> = {};
  for (const key of keys) {
    const entry = merged[key] as BotMcpOff;
    sorted[key] = { all: entry.all, off: sortedUnique(entry.off) };
  }
  const text = JSON.stringify(sorted);
  if (size(text) > MAX_TEXT_LENGTH) throw new BotMcpOffLimit("length");
  return text;
}
