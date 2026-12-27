/** Keep existing opt-outs effective when deciding whether to auto-start a vault card. */
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { ShellSnapshot } from "../../state/shell";

const MANUAL_KEY = "bots.manual_vaults";

type VaultAutoSnapshot = Pick<ShellSnapshot, "settings" | "workspaces">;

/** Whether `row` is a vault the switch applies to: registered, persistent, ordinary or protected
 * and not mid-setup, in a window that is not chat-only. */
function eligibleVault(snapshot: VaultAutoSnapshot, row: WorkspaceJson): boolean {
  return (
    snapshot.workspaces?.chat_only === false &&
    row.kind === "vault" &&
    row.persistent &&
    (row.policy === "ordinary" || row.policy === "protected") &&
    row.bootstrap !== "pending"
  );
}

/** The ids in the effective `bots.manual_vaults`, or null when it can't be read: the server's
 * `"!unreadable"` for a stored list it refused, or anything but a JSON array of strings. A value
 * not sent at all is the default, none. */
function manualIds(effective: unknown): string[] | null {
  if (effective === undefined) return [];
  if (typeof effective !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(effective);
    return Array.isArray(parsed) && parsed.every((id) => typeof id === "string") ? parsed : null;
  } catch {
    return null;
  }
}

/** Whether vault `vaultId`'s Bots work on their own, as the server would answer: the vault is
 * eligible, the settings are loaded and writable, `bots.manual_vaults` reads as a list and doesn't
 * name it. Anything unknown is off. */
export function vaultAutoOn(snapshot: VaultAutoSnapshot, vaultId: string | undefined): boolean {
  const row = snapshot.workspaces?.workspaces.find((item) => item.workspace_id === vaultId);
  if (row === undefined || !eligibleVault(snapshot, row)) return false;
  if (snapshot.settings === null || snapshot.settings.read_only) return false;
  const listed = manualIds(snapshot.settings.effective[MANUAL_KEY]);
  return listed !== null && !listed.includes(row.workspace_id);
}
