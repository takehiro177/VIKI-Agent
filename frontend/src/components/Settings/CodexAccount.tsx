import { useId } from "react";
import { t } from "../../i18n/t";
import type { CodexAccount as Account } from "../../state/codexProvider";
import { AgentIcon } from "../AgentMark/AgentMark";

const SETUP_URL = "https://developers.openai.com/codex/cli";

export function CodexAccountControls({ account }: { account: Account }) {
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

export function CodexAccountMessage({ account }: { account: Account }) {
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

export function CodexAccountCard({
  account,
  onOpenUrl,
}: {
  account: Account;
  onOpenUrl: (url: string) => void;
}) {
  const titleId = useId();
  const state = account.status?.state;
  const pending = account.status?.login_pending;
  const status = pending
    ? t("codex.account.pending")
    : state
      ? t(`codex.account.${state}`)
      : t(account.busy ? "codex.account.checking" : "codex.account.unknown");
  return (
    <section className="settings-card" aria-labelledby={titleId}>
      <div className="settings-card-head">
        <h3 id={titleId} className="settings-card-title">
          <AgentIcon agent="codex" /> {t("codex.agent")}
        </h3>
        <span
          className="settings-pill"
          data-tone={state === "ready" ? "ready" : "attention"}
          role="status"
        >
          {status}
        </span>
        <CodexAccountControls account={account} />
      </div>
      <p>{t("codex.account.about")}</p>
      {Boolean(pending || account.error || state === "missing") && (
        <p>
          <CodexAccountMessage account={account} />
        </p>
      )}
      {state !== "ready" && (
        <button type="button" className="btn txt sm" onClick={() => onOpenUrl(SETUP_URL)}>
          {t("codex.account.guide")}
        </button>
      )}
    </section>
  );
}
