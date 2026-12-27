import { t, tf } from "../../i18n/t";
import type { CodexAccount } from "../../state/codexProvider";
import "./Cards.css";

export const CODEX_CLI_SETUP_URL = "https://developers.openai.com/codex/cli";

/** The user has to install or update the CLI before a check can say more. */
export function needsCodexCli({ status }: CodexAccount): boolean {
  return status?.state === "missing" || status?.state === "outdated";
}

export function CodexCheckButton({
  account,
  className = "btn txt sm",
}: {
  account: CodexAccount;
  className?: string;
}) {
  return (
    <button type="button" className={className} disabled={account.busy} onClick={account.check}>
      {t("codex.account.check")}
    </button>
  );
}

export function CodexLoginButton({ account }: { account: CodexAccount }) {
  if (account.status?.login_pending) {
    return (
      <button type="button" className="btn txt sm" disabled={account.busy} onClick={account.cancel}>
        {t("codex.account.cancel")}
      </button>
    );
  }
  if (account.status?.state !== "signed_out" && account.status?.state !== "ready") return null;
  return (
    <button type="button" className="btn alt sm" disabled={account.busy} onClick={account.signIn}>
      {t(
        account.status.state === "ready" ? "codex.account.sign_in_again" : "codex.account.sign_in",
      )}
    </button>
  );
}

export function CodexAccountControls({ account }: { account: CodexAccount }) {
  return (
    <div className="settings-actions">
      <CodexLoginButton account={account} />
      <CodexCheckButton account={account} />
    </div>
  );
}

export function codexNotifyMessage({ status }: CodexAccount): string | undefined {
  return status?.reason === "notify" && status.config_path
    ? tf("codex.account.notify", { path: status.config_path })
    : undefined;
}

export function CodexAccountMessage({ account }: { account: CodexAccount }) {
  const notify = codexNotifyMessage(account);
  if (notify)
    return (
      <span role="status" className="codex-notify">
        {notify}
      </span>
    );
  if (account.error) return <span role="alert">{t(`codex.account.error.${account.error}`)}</span>;
  const message = account.status?.login_pending
    ? t("codex.account.browser")
    : account.busy
      ? t("codex.account.checking")
      : needsCodexCli(account)
        ? t("codex.account.install")
        : account.status === null
          ? t("codex.account.unknown")
          : t(`codex.account.${account.status.state}`);
  return <span role="status">{message}</span>;
}
