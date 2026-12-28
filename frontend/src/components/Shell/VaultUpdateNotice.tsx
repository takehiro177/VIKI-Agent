/**
 * The app-wide strip that says an update brought new vault files or new team Bot text. Renders null
 * when there is neither.
 */
import type { ReactElement } from "react";
import { t, tf, tn } from "../../i18n/t";
import type { VaultPlan } from "../../state/vaultUpdates";
import "./Banners.css";

export interface VaultUpdateNoticeProps {
  files: VaultPlan | null;
  bots: number;
  onReviewFiles(): void;
  /** For a hand-built vault, whose changes are compared in a chat. */
  onReviewInChat(plan: VaultPlan): void;
  onReviewBots(): void;
  onDismiss(): void;
}

export function VaultUpdateNotice({
  files,
  bots,
  onReviewFiles,
  onReviewInChat,
  onReviewBots,
  onDismiss,
}: VaultUpdateNoticeProps): ReactElement | null {
  if (!files && bots === 0) return null;
  return (
    <div className="readiness-banner vault-update-banner" role="status">
      <div className="vault-update-lines">
        {files ? (
          <span>
            {tf(files.hand_built ? "vault_updates.files_hand_built" : "vault_updates.files", {
              version: files.to_version,
            })}
          </span>
        ) : null}
        {bots > 0 ? <span>{tn("vault_updates.bots", bots, { count: bots })}</span> : null}
      </div>
      <div className="chat-only-banner-actions">
        {files ? (
          <button
            type="button"
            className="btn alt sm"
            onClick={() => (files.hand_built ? onReviewInChat(files) : onReviewFiles())}
          >
            {t(files.hand_built ? "vault_updates.review_chat" : "vault_updates.review_files")}
          </button>
        ) : null}
        {bots > 0 ? (
          <button type="button" className="btn alt sm" onClick={onReviewBots}>
            {t("vault_updates.review_bots")}
          </button>
        ) : null}
        <button type="button" className="btn alt sm" onClick={onDismiss}>
          {t("vault_updates.dismiss")}
        </button>
      </div>
    </div>
  );
}
