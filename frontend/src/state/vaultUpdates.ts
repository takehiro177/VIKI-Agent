/**
 * What an app update brought to the active vault: newer vault files and team Bot text that differs.
 * Each is read once per vault and again when `refreshKey` changes, so an update the owner just took
 * leaves the notice. What was dismissed lives in the `vaults.updates_seen` setting.
 */
import { useEffect, useRef, useState } from "react";
import type { StarterPlan } from "../clients/app/shellApi";
import type { BotsApi } from "../clients/messaging/botsApi";
import type { ProfileApi } from "../clients/profiles/profileApi";
import { teamRoster } from "../components/Bots/team";
import { readTeamText, TEAM_TEXT_HASH, teamTextCandidates } from "../components/Bots/teamText";

export const SEEN_KEY = "vaults.updates_seen";
// The server refuses a `vaults.updates_seen` past either.
const MAX_VAULTS = 64;
const MAX_CHARS = 8192;

export interface Seen {
  /** Hand-built vaults only: the version the comparison starts from. */
  base?: number;
  /** The starter version dismissed. */
  starter?: number;
  /** `TEAM_TEXT_HASH` as dismissed. */
  team?: string;
}

/** A plan without a starter record, asked for with a base, is marked `hand_built`. */
export type VaultPlan = StarterPlan & { hand_built?: true };

export type UpdatePart = "files" | "bots";

type Effective = Readonly<Record<string, unknown>> | null | undefined;

const isVersion = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 9999;

function asSeen(value: unknown): Seen {
  if (typeof value !== "object" || value === null) return {};
  const { base, starter, team } = value as Record<string, unknown>;
  return {
    ...(isVersion(base) ? { base } : {}),
    ...(isVersion(starter) ? { starter } : {}),
    ...(typeof team === "string" && /^[0-9a-f]{8}$/.test(team) ? { team } : {}),
  };
}

function seenMap(effective: Effective): Record<string, Seen> {
  const text = effective?.[SEEN_KEY];
  if (typeof text !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed)
        .map(([id, value]) => [id, asSeen(value)] as const)
        .filter(([, seen]) => Object.keys(seen).length > 0),
    );
  } catch {
    return {};
  }
}

export function seenOf(effective: Effective, id: string): Seen {
  return seenMap(effective)[id] ?? {};
}

/** The setting's new text: `change` merged into one vault's entry, the others kept. When that would
 * pass the server's limits, other vaults' entries go, those not in `knownIds` first. */
export function withSeen(
  effective: Effective,
  id: string,
  change: Seen,
  knownIds: readonly string[],
): string {
  const map = seenMap(effective);
  map[id] = { ...map[id], ...change };
  const known = new Set(knownIds);
  const others = Object.keys(map)
    .filter((key) => key !== id)
    .sort((a, b) => Number(known.has(a)) - Number(known.has(b)));
  const text = () =>
    JSON.stringify(
      Object.fromEntries(
        Object.keys(map)
          .sort()
          .map((key) => [key, Object.fromEntries(Object.entries(map[key] as Seen).sort())]),
      ),
    );
  let next = text();
  for (const key of others) {
    if (Object.keys(map).length <= MAX_VAULTS && next.length <= MAX_CHARS) break;
    delete map[key];
    next = text();
  }
  return next;
}

export interface VaultUpdatesInput {
  /** The vault the notice is about; null when there must be none. */
  vaultId: string | null;
  /** The effective settings; null until they are read. */
  effective: Effective;
  starterPlan: ((workspaceId: string, base?: number) => Promise<VaultPlan>) | undefined;
  botsApi: Pick<BotsApi, "list"> | undefined;
  profileApi: Pick<ProfileApi, "get"> | undefined;
  patch(changes: Record<string, unknown>): Promise<unknown>;
  /** Registered workspaces, whose entries are dropped last. */
  knownIds?: readonly string[];
  /** A change reads the vault again. */
  refreshKey?: string;
}

interface Read {
  vaultId: string;
  /** Absent when the files were not read. */
  plan: VaultPlan | undefined;
  /** Differing Bots; absent when their text was not read. */
  bots: number | undefined;
  /** A hand-built vault's base, saved again on Dismiss while the first save may be under way. */
  base: number | undefined;
}

export interface VaultUpdates {
  files: VaultPlan | null;
  bots: number;
  dismiss(): void;
  /** Hides one part of this vault's notice in this window. */
  hide(part: UpdatePart): void;
}

export function useVaultUpdates(input: VaultUpdatesInput): VaultUpdates {
  const latest = useRef(input);
  latest.current = input;
  const [read, setRead] = useState<Read | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const { vaultId, effective, refreshKey } = input;
  const ready = Boolean(effective);
  const hasPlan = Boolean(input.starterPlan);
  const hasBots = Boolean(input.botsApi);
  const hasProfiles = Boolean(input.profileApi);

  function save(id: string, change: Seen): void {
    const { effective: now, patch, knownIds = [] } = latest.current;
    patch({ [SEEN_KEY]: withSeen(now, id, change, knownIds) }).catch(() => {});
  }

  // Keyed on what can change the answer; the callers' functions are read through `latest`.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a settings change must not re-read
  useEffect(() => {
    if (!vaultId || !ready) return;
    let live = true;
    const { starterPlan, botsApi, profileApi } = latest.current;
    const rows = botsApi
      ? botsApi.list().then(
          ({ bots }) => bots,
          () => null,
        )
      : Promise.resolve(null);

    let used: number | undefined;
    async function readFiles(): Promise<VaultPlan | undefined> {
      if (!starterPlan || !vaultId) return undefined;
      const plan = await starterPlan(vaultId);
      if (plan.state !== "none") return plan;
      // No starter record: only a vault that uses the team is compared.
      const all = await rows;
      if (!live || !all || !teamRoster(all, vaultId).seats.some(({ bot }) => bot)) return undefined;
      let { base } = seenOf(latest.current.effective, vaultId);
      if (base === undefined) {
        if (!isVersion(plan.to_version)) return undefined;
        base = plan.to_version;
        save(vaultId, { base });
      }
      used = base;
      // The server compares from an older review record when the vault has one.
      const compared = await starterPlan(vaultId, base);
      return compared.state === "none" ? undefined : compared;
    }

    async function readBots(): Promise<number | undefined> {
      if (!profileApi || !vaultId) return undefined;
      if (seenOf(latest.current.effective, vaultId).team === TEAM_TEXT_HASH) return undefined;
      const here = (await rows)?.filter((bot) => bot.workspace_id === vaultId);
      if (!here || teamTextCandidates(here).length === 0) return undefined;
      return (await readTeamText(here, profileApi)).length;
    }

    const failed = () => undefined;
    Promise.all([readFiles().catch(failed), readBots().catch(failed)]).then(([plan, bots]) => {
      if (live) setRead({ vaultId, plan, bots, base: used });
    });
    return () => {
      live = false;
    };
  }, [vaultId, ready, hasPlan, hasBots, hasProfiles, refreshKey]);

  const current = read && read.vaultId === vaultId && ready ? read : null;
  const seen = current ? seenOf(effective, current.vaultId) : {};
  const shown = (part: UpdatePart) => current !== null && !hidden.has(`${current.vaultId}:${part}`);
  const plan = current?.plan;
  const files =
    shown("files") && plan?.notify && plan.to_version > (seen.starter ?? 0) ? plan : null;
  const bots = shown("bots") && seen.team !== TEAM_TEXT_HASH ? (current?.bots ?? 0) : 0;

  function hideParts(...parts: UpdatePart[]): void {
    if (!vaultId) return;
    setHidden((was) => new Set([...was, ...parts.map((part) => `${vaultId}:${part}`)]));
  }

  return {
    files,
    bots,
    dismiss() {
      if (!current) return;
      // A part a review button hid was not dismissed: it returns until it is taken or declined.
      const change: Seen = {
        ...(current.base === undefined ? {} : { base: current.base }),
        ...(shown("files") && isVersion(current.plan?.to_version)
          ? { starter: current.plan.to_version }
          : {}),
        ...(shown("bots") && current.bots !== undefined ? { team: TEAM_TEXT_HASH } : {}),
      };
      hideParts("files", "bots");
      if (Object.keys(change).length > 0) save(current.vaultId, change);
    },
    hide: (part) => hideParts(part),
  };
}
