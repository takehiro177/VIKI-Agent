/**
 * One "Claude account" select per folder or Bot, writing `chat.claude_account_picks`: Default
 * removes the target's key, an account sets it. A pick naming an account this launch does not
 * run stays selected, labelled as gone, until it is changed: a new chat there refuses to start
 * rather than fall back. A row with nothing to offer is left out. One write at a time for the
 * whole group, since each write rebuilds the map from the newest document.
 */
import { type ReactElement, useId, useState } from "react";
import { ShellApiError } from "../../clients/app/shellApi";
import { errorText, t } from "../../i18n/t";
import { type AccountPicking, accountName, offersPick } from "./claudeAccounts";
import "./ClaudeAccountsField.css";

export interface AccountPickRow {
  /** `workspace:<id>` or `bot:<bot id>`. */
  target: string;
  label: string;
}

export interface ClaudeAccountPicksProps {
  picking: AccountPicking;
  rows: readonly AccountPickRow[];
  /** The Default option's text; the default account's own name when absent. */
  defaultLabel?: string;
  hint?: string;
}

export function ClaudeAccountPicks({
  picking,
  rows,
  defaultLabel = t("accounts.default"),
  hint,
}: ClaudeAccountPicksProps): ReactElement | null {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function choose(target: string, account: string): Promise<void> {
    if (busy || picking.disabled) return;
    setBusy(true);
    setSaved(null);
    setError(null);
    try {
      await picking.choose(target, account);
      setSaved(target);
    } catch (failure) {
      setError(
        errorText(failure instanceof ShellApiError ? failure : new ShellApiError(0, "unavailable")),
      );
    } finally {
      setBusy(false);
    }
  }

  const offered = rows.filter((row) => offersPick(picking, row.target));
  if (offered.length === 0) return null;
  const hintId = `${id}-hint`;
  return (
    <div className="claude-account-picks" aria-busy={busy || undefined}>
      {offered.map((row) => {
        const value = picking.picks[row.target] ?? "default";
        const gone =
          value !== "default" && !picking.accounts.some((account) => account.id === value);
        return (
          <label className="claude-account-pick" key={row.target}>
            {row.label}
            <select
              className="settings-select"
              value={value}
              disabled={picking.disabled}
              // Only read as disabled: a disabled select would drop the keyboard focus.
              aria-disabled={busy || undefined}
              {...(hint ? { "aria-describedby": hintId } : {})}
              onChange={(event) => void choose(row.target, event.target.value)}
            >
              <option value="default">{defaultLabel}</option>
              {picking.accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {accountName(account)}
                </option>
              ))}
              {gone ? <option value={value}>{t("accounts.pick.gone")}</option> : null}
            </select>
          </label>
        );
      })}
      {hint ? (
        <p className="settings-row-desc" id={hintId}>
          {hint}
        </p>
      ) : null}
      <span role="status">{saved !== null ? t("common.state.saved") : ""}</span>
      {error !== null ? (
        <p className="settings-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
