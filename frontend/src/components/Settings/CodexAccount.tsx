import { useId } from "react";
import { t } from "../../i18n/t";
import type { CodexAccount as Account } from "../../state/codexProvider";
import { AgentIcon } from "../AgentMark/AgentMark";
import {
  CODEX_CLI_SETUP_URL,
  CodexAccountControls,
  CodexAccountMessage,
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
  const status = pending
    ? t("codex.account.pending")
    : state
      ? t(`codex.account.${state}`)
      : t(account.busy ? "codex.account.checking" : "codex.account.unknown");
  return (
    <section className="settings-card" aria-labelledby={titleId}>
      <div className="settings-card-head">
        <h3 id={titleId} className="settings-card-title">
          <AgentIcon agent="codex" /> {t("chat.agent.codex")}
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
        <button type="button" className="btn txt sm" onClick={() => onOpenUrl(CODEX_CLI_SETUP_URL)}>
          {t("codex.account.guide")}
        </button>
      )}
    </section>
  );
}
