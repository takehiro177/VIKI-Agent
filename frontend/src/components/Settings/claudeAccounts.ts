/**
 * The two settings behind several Claude accounts, read and written as the server stores them:
 * `chat.claude_accounts` (a JSON array of `{id, label, folder}`, read at the next launch) and
 * `chat.claude_account_picks` (a JSON object from `workspace:<id>` or `bot:<id>` to an account id
 * or "default", read at each new chat's start). Which accounts run this launch comes from
 * capabilities (`provider.claude.accounts`), never from the saved list.
 */
import type { Capabilities, ClaudeAccountView } from "../../clients/app/shellApi";
import { t } from "../../i18n/t";
import type { PlatformKind } from "../../platform";
import type { ShellSnapshot, ShellStore } from "../../state/shell";

export const ACCOUNTS_KEY = "chat.claude_accounts";
export const PICKS_KEY = "chat.claude_account_picks";
export const MAX_ACCOUNTS = 8;
export const MAX_LABEL = 40;

export interface SavedAccount {
  id: string;
  label: string;
  folder: string;
}

function parsed(value: unknown): unknown {
  if (typeof value !== "string") return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** The saved accounts in their order; anything unreadable reads as none. */
export function savedAccounts(value: unknown): SavedAccount[] {
  const list = parsed(value);
  if (!Array.isArray(list)) return [];
  return list.flatMap((item): SavedAccount[] =>
    item !== null &&
    typeof item === "object" &&
    typeof item.id === "string" &&
    typeof item.label === "string" &&
    typeof item.folder === "string"
      ? [{ id: item.id, label: item.label, folder: item.folder }]
      : [],
  );
}

/** The picks map; anything unreadable reads as no picks. */
export function accountPicks(value: unknown): Record<string, string> {
  const map = parsed(value);
  if (map === null || typeof map !== "object" || Array.isArray(map)) return {};
  return Object.fromEntries(
    Object.entries(map as Record<string, unknown>).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

/** The picks value with `target` set to `account`; "default" removes the key, since no pick
 * already means the default. */
export function withPick(
  picks: Readonly<Record<string, string>>,
  target: string,
  account: string,
): string {
  const next = { ...picks };
  if (account === "default") delete next[target];
  else next[target] = account;
  return JSON.stringify(next);
}

/** The extra accounts active this launch: every listed account but the default. */
export function extraAccounts(capabilities: Capabilities | null): readonly ClaudeAccountView[] {
  return (capabilities?.provider.claude.accounts ?? []).filter(
    (account) => account.id !== "default",
  );
}

export function accountName(account: ClaudeAccountView): string {
  return account.label ?? t("accounts.default");
}

/** Whether `path` is absolute on `platform`, as the server's own check reads it there: a drive
 * letter and a separator, or a UNC share, on Windows; a leading slash elsewhere. */
export function looksAbsolute(path: string, platform: PlatformKind): boolean {
  if (platform !== "windows") return path.startsWith("/");
  return /^[A-Za-z]:[\\/]/.test(path) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+/.test(path);
}

/** What a folder or Bot pick control needs: the extra accounts of this launch, the stored picks
 * and a write that rebuilds the map from the newest document at call time. */
export interface AccountPicking {
  accounts: readonly ClaudeAccountView[];
  picks: Readonly<Record<string, string>>;
  /** The document is not loaded or is read-only. */
  disabled: boolean;
  /** Rejects with the store's error (a `ShellApiError`). */
  choose(target: string, account: string): Promise<void>;
}

/** Whether `target`'s control has anything to offer: an extra account, or a stored pick whose
 * account is gone, which refuses every new chat there until it is changed. */
export function offersPick(picking: AccountPicking, target: string): boolean {
  return picking.accounts.length > 0 || (picking.picks[target] ?? "default") !== "default";
}

/** null while no extra account is active this launch and no pick names one: then there is
 * nothing to pick anywhere. */
export function accountPicking(store: ShellStore, snapshot: ShellSnapshot): AccountPicking | null {
  const accounts = extraAccounts(snapshot.capabilities);
  const settings = snapshot.settings;
  const picks = accountPicks(settings?.effective[PICKS_KEY]);
  if (accounts.length === 0 && Object.values(picks).every((id) => id === "default")) return null;
  return {
    accounts,
    picks,
    disabled: settings === null || settings.read_only,
    async choose(target, account) {
      const latest = accountPicks(store.getSnapshot().settings?.effective[PICKS_KEY]);
      await store.patch({ [PICKS_KEY]: withPick(latest, target, account) });
    },
  };
}
