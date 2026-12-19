/** Announces other live Claude Code sessions using the same vault without taking focus. */
import { type ReactElement, useId } from "react";
import type { OtherSession } from "../../protocol";
import "./VaultBanner.css";

export interface VaultBannerProps {
  /** vault.sessions: the live claude sessions whose cwd is the vault and that we do not own. */
  others: readonly OtherSession[];
}

function sessionName(session: OtherSession): string {
  return session.title.trim() || "Untitled session";
}

export function VaultBanner({ others }: VaultBannerProps): ReactElement | null {
  const descriptionId = useId();
  const first = others[0];
  if (!first) return null;
  const more = others.length > 1 ? ` and ${others.length - 1} more` : "";
  const explanation =
    others.length === 1
      ? "Another Claude Code session has this folder open. It may be idle."
      : `${others.length} other Claude Code sessions have this folder open. They may be idle.`;
  return (
    <>
      <div
        className="vault-banner jp"
        role="status"
        aria-live="polite"
        aria-describedby={descriptionId}
      >
        <span className="vault-banner-dot" aria-hidden="true" />
        <span className="vault-banner-title">
          Also using this vault: <bdi>{sessionName(first)}</bdi>
          {more}
        </span>
      </div>
      <details className="vault-banner-details jp">
        <summary id={descriptionId}>{explanation}</summary>
        <ul>
          {others.map((session) => (
            <li key={`${session.session_id}:${session.pid}`}>
              <bdi>{sessionName(session)}</bdi>
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}
