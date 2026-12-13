import { t } from "../../i18n/t";
import type { CodexAccount } from "../../state/codexProvider";

export const CODEX_CLI_SETUP_URL = "https://developers.openai.com/codex/cli";

export function CodexAccountControls({ account }: { account: CodexAccount }) {
  const pending = account.status?.login_pending === true;
  const state = account.status?.state;
  return (
    <div className="settings-actions">
      {!pending && (state === "signed_out" || state === "ready") && (
        <button
          type="button"
          className="btn alt sm"
          disabled={account.busy}
          onClick={account.signIn}
        >
          {t("codex.account.sign_in")}
        </button>
      )}
      <button type="button" className="btn txt sm" disabled={account.busy} onClick={account.check}>
        {t("codex.account.check")}
      </button>
      {pending && (
        <button
          type="button"
          className="btn txt sm"
          disabled={account.busy}
          onClick={account.cancel}
        >
          {t("codex.account.cancel")}
        </button>
      )}
    </div>
  );
}

export function CodexAccountMessage({ account }: { account: CodexAccount }) {
  if (account.error) return <span role="alert">{t(`codex.account.error.${account.error}`)}</span>;
  const message = account.status?.login_pending
    ? t("codex.account.browser")
    : account.busy
      ? t("codex.account.checking")
      : account.status?.state === "missing"
        ? t("codex.account.install")
        : account.status === null
          ? t("codex.account.unknown")
          : t(`codex.account.${account.status.state}`);
  return <span role="status">{message}</span>;
}
