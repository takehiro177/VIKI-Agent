import { useId } from "react";
import { t } from "../../i18n/t";
import type { CodexAccount as Account } from "../../state/codexProvider";
import { AgentIcon } from "../AgentMark/AgentMark";
import {
  CODEX_CLI_SETUP_URL,
  CodexAccountMessage,
  CodexCheckButton,
  CodexLoginButton,
  needsCodexCli,
} from "../Cards/CodexSignIn";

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
  const notify = account.status?.reason === "notify";
  const status = pending
    ? t("codex.account.pending")
    : state
      ? t(`codex.account.${state}`)
      : t(account.busy ? "codex.account.checking" : "codex.account.unknown");
  const login = state === "ready" ? "signed_in" : state === "signed_out" ? "signed_out" : "unknown";
  const version = account.status?.version;
  return (
    <section className="settings-card" aria-labelledby={titleId}>
      <div className="settings-card-head">
        <h3 id={titleId} className="settings-card-title">
          <AgentIcon agent="codex" size={20} />
          {t("chat.agent.codex")}
        </h3>
        <span
          className="settings-pill"
          data-tone={
            state === "ready" && !pending ? "ready" : needsCodexCli(account) ? "error" : "attention"
          }
          role="status"
        >
          {status}
        </span>
        <div className="settings-actions">
          <CodexCheckButton account={account} className="btn alt sm" />
        </div>
      </div>
      <dl className="settings-facts">
        <div>
          <dt>{t("workspaces.provider.version")}</dt>
          <dd className="mono">{version || "—"}</dd>
        </div>
        <div>
          <dt>{t("providers.source")}</dt>
          <dd>
            {version || state === "ready" || state === "signed_out"
              ? t("providers.source.installed")
              : "—"}
          </dd>
        </div>
        <div>
          <dt>{t("workspaces.provider.login")}</dt>
          <dd>{pending ? t("codex.account.pending") : t(`workspaces.provider.login.${login}`)}</dd>
        </div>
      </dl>
      <p className="provider-profile">{t("codex.account.about")}</p>
      {Boolean(pending || account.error || needsCodexCli(account) || notify) && (
        <p>
          <CodexAccountMessage account={account} />
        </p>
      )}
      <div className="settings-actions">
        <CodexLoginButton account={account} />
        {state !== "ready" && !pending && !notify && (
          <button
            type="button"
            className="btn txt sm"
            onClick={() => onOpenUrl(CODEX_CLI_SETUP_URL)}
          >
            {t("codex.account.guide")}
          </button>
        )}
      </div>
    </section>
  );
}
