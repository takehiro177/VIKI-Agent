/**
 * Settings › Chat's Claude accounts: the default account and the saved ones, each with Remove
 * (not the default), an Add form, and a Sign in button for every account this launch runs on.
 *
 * The saved list (`chat.claude_accounts`) applies at the next launch, while Sign in can only
 * reach an account this launch already runs (`provider.claude.accounts` in capabilities), so a
 * saved account that is not active yet says so instead of offering Sign in. Each change saves
 * the whole list through the page's own queue, which shows the server's field code under the
 * control; the Add form keeps what was typed until the saved list holds the new account.
 */
import { type FormEvent, type ReactElement, useEffect, useId, useRef, useState } from "react";
import { type ProviderLoginApi, ProviderLoginApiError } from "../../clients/app/providerLoginApi";
import type { ClaudeAccountView } from "../../clients/app/shellApi";
import type { Key } from "../../i18n/index";
import { t, tf } from "../../i18n/t";
import { platformKind } from "../../platform";
import {
  looksAbsolute,
  MAX_ACCOUNTS,
  MAX_FOLDER,
  MAX_LABEL,
  type SavedAccount,
  savedAccounts,
} from "./claudeAccounts";
import "./ClaudeAccountsField.css";

export interface ClaudeAccountsFieldProps {
  /** `chat.claude_accounts`'s effective value. */
  value: unknown;
  /** The accounts this launch runs on, the default first. */
  active: readonly ClaudeAccountView[];
  labelId: string;
  readOnlyNoticeId: string | null;
  /** Absent: no Sign in buttons. */
  signIn?: ProviderLoginApi | undefined;
  /** Takes a function from the newest list (queued saves included) to the JSON to save, so two
   * quick changes build on each other instead of on the list this field was drawn with. */
  onChange: (update: (current: unknown) => string) => void;
}

function SignInButton({
  api,
  account,
  name,
}: {
  api: ProviderLoginApi;
  account: string;
  name: string;
}): ReactElement {
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const call = useRef<AbortController | null>(null);
  useEffect(() => () => call.current?.abort(), []);

  async function open(): Promise<void> {
    if (busy) return;
    const controller = new AbortController();
    call.current = controller;
    setBusy(true);
    setOpened(false);
    setRefusal(null);
    try {
      await api.open(controller.signal, account);
      setOpened(true);
    } catch (error) {
      setRefusal(error instanceof ProviderLoginApiError ? error.code : "unavailable");
    }
    setBusy(false);
  }

  return (
    <span className="claude-account-signin">
      <button
        type="button"
        className="btn alt sm"
        disabled={busy}
        aria-label={tf("accounts.sign_in_label", { label: name })}
        onClick={() => void open()}
      >
        {busy ? t("shell.signin.opening") : t("shell.signin.button")}
      </button>
      <span role="status">{opened ? t("accounts.sign_in_opened") : ""}</span>
      {refusal !== null ? (
        <span className="settings-error" role="alert">
          {refusal === "provider_unavailable"
            ? t("shell.signin.provider")
            : refusal === "unknown_account"
              ? t("accounts.sign_in_unknown")
              : t("shell.signin.failed")}
        </span>
      ) : null}
    </span>
  );
}

function folderKey(folder: string): string {
  return platformKind() === "windows" ? folder.toLowerCase() : folder;
}

export function ClaudeAccountsField({
  value,
  active,
  labelId,
  readOnlyNoticeId,
  signIn,
  onChange,
}: ClaudeAccountsFieldProps): ReactElement {
  const id = useId();
  const saved = savedAccounts(value);
  const [label, setLabel] = useState("");
  const [folder, setFolder] = useState("");
  const [problem, setProblem] = useState<Key | null>(null);
  /** The id of the account the last Add sent; the form clears once the list holds it. */
  const [pending, setPending] = useState<string | null>(null);
  const readOnly = readOnlyNoticeId !== null;
  const full = saved.length >= MAX_ACCOUNTS;

  if (pending !== null && saved.some((account) => account.id === pending)) {
    setPending(null);
    setLabel("");
    setFolder("");
  }

  function write(change: (current: readonly SavedAccount[]) => readonly SavedAccount[]): void {
    onChange((current) => JSON.stringify(change(savedAccounts(current))));
  }

  function add(event: FormEvent): void {
    event.preventDefault();
    if (readOnly || full) return;
    const name = label.trim();
    const path = folder.trim();
    const platform = platformKind();
    const check: Key | null =
      name === ""
        ? "accounts.add.label_required"
        : !looksAbsolute(path, platform)
          ? platform === "windows"
            ? "accounts.add.folder_relative"
            : "accounts.add.folder_relative_posix"
          : saved.some((account) => folderKey(account.folder) === folderKey(path))
            ? "accounts.add.folder_taken"
            : null;
    setProblem(check);
    if (check !== null) return;
    const account = { id: crypto.randomUUID(), label: name, folder: path };
    setPending(account.id);
    write((current) => [...current, account]);
  }

  function hint(account: ClaudeAccountView | undefined, name: string): ReactElement {
    if (account === undefined)
      return <p className="settings-row-desc">{t("accounts.not_active")}</p>;
    return (
      <>
        {signIn ? <SignInButton api={signIn} account={account.id} name={name} /> : null}
        {account.folder_exists ? null : (
          <p className="settings-row-desc">{t("accounts.folder_missing")}</p>
        )}
      </>
    );
  }

  const describedBy = readOnly ? { "aria-describedby": readOnlyNoticeId } : {};
  const defaultName = t("accounts.default");
  return (
    <div className="claude-accounts">
      <p className="settings-row-desc">{t("accounts.restart_note")}</p>
      <ul className="claude-accounts-list" aria-labelledby={labelId}>
        <li className="claude-account">
          <span className="claude-account-name">{defaultName}</span>
          {hint(
            active.find((account) => account.id === "default"),
            defaultName,
          )}
        </li>
        {saved.map((account) => (
          <li className="claude-account" key={account.id}>
            <span className="claude-account-name">{account.label}</span>
            <span className="claude-account-folder mono">{account.folder}</span>
            <button
              type="button"
              className="btn txt sm"
              disabled={readOnly}
              aria-label={tf("accounts.remove_label", { label: account.label })}
              {...describedBy}
              onClick={() => write((current) => current.filter((row) => row.id !== account.id))}
            >
              {t("accounts.remove")}
            </button>
            {hint(
              active.find((row) => row.id === account.id),
              account.label,
            )}
          </li>
        ))}
      </ul>
      <form className="claude-accounts-add" aria-labelledby={`${id}-add`} onSubmit={add} noValidate>
        <h4 className="claude-accounts-add-title" id={`${id}-add`}>
          {t("accounts.add.heading")}
        </h4>
        <label className="claude-accounts-field">
          {t("accounts.add.label")}
          <input
            className="settings-text"
            value={label}
            maxLength={MAX_LABEL}
            disabled={readOnly || full}
            onChange={(event) => setLabel(event.target.value)}
          />
        </label>
        <label className="claude-accounts-field">
          {t("accounts.add.folder")}
          <input
            className="settings-text mono"
            value={folder}
            maxLength={MAX_FOLDER}
            disabled={readOnly || full}
            aria-describedby={`${id}-folder-hint`}
            spellCheck={false}
            onChange={(event) => setFolder(event.target.value)}
          />
        </label>
        <p className="settings-row-desc" id={`${id}-folder-hint`}>
          {t("accounts.add.folder_hint")}
        </p>
        <div>
          <button type="submit" className="btn alt sm" disabled={readOnly || full} {...describedBy}>
            {t("accounts.add.button")}
          </button>
        </div>
        {full ? <p className="settings-row-desc">{t("accounts.add.full")}</p> : null}
        {problem !== null ? (
          <p className="settings-error" role="alert">
            {t(problem)}
          </p>
        ) : null}
      </form>
    </div>
  );
}
