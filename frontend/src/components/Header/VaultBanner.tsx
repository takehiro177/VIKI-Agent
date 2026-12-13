/** Announces other live sessions using the same vault. It can appear beside the reconnect banner; transcript titles render as text and the status does not take focus. */
import type { ReactElement } from "react";
import type { OtherSession } from "../../protocol";
import "./VaultBanner.css";

export interface VaultBannerProps {
  /** vault.sessions: the live claude sessions whose cwd is the vault and that we do not own. */
  others: readonly OtherSession[];
}

export function VaultBanner({ others }: VaultBannerProps): ReactElement | null {
  const first = others[0];
  if (!first) return null;
  const more = others.length > 1 ? ` and ${others.length - 1} more` : "";
  const text = `Also using this vault: ${first.title || "Untitled session"}${more}`;
  return (
    <div className="vault-banner jp" role="status" aria-live="polite">
      <span className="vault-banner-dot" aria-hidden="true" />
      <span>{text}</span>
    </div>
  );
}
