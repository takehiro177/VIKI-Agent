import { type ReactElement, useEffect, useId, useRef, useState } from "react";
import type { SessionMetadata } from "../../clients/conversations/sessionMetadataApi";
import { isComposingKeydown } from "../Composer/ime";
import { useModalFocus } from "../Dialog/useModalFocus";
import "./SessionRenameDialog.css";

export interface SessionRenameDialogProps {
  session: SessionMetadata;
  pending: boolean;
  errorCode: string | null;
  onSave: (title: string) => Promise<SessionMetadata | null>;
  onReload: () => void;
  onClose: () => void;
  restoreFocus?: () => HTMLElement | null;
  /** The dialog's heading and its field's label; a chat's own words when left out. */
  heading?: string;
  fieldLabel?: string;
  /** The failure line for a save that returned nothing or threw (a conflict keeps its own line);
   * a chat's own words when left out. */
  failedText?: string;
  /** Save stays off while the trimmed name is empty; a chat's dialog allows an empty name. */
  requireName?: boolean;
}

export function SessionRenameDialog({
  session,
  pending,
  errorCode,
  onSave,
  onReload,
  onClose,
  restoreFocus,
  heading = "Rename session",
  fieldLabel = "Session name",
  failedText = "Could not save. Reload and check the saved state.",
  requireName = false,
}: SessionRenameDialogProps): ReactElement {
  const [title, setTitle] = useState(session.title);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(true);
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const inputId = useId();
  useModalFocus({
    active: true,
    dialogRef,
    initialFocusRef: inputRef,
    onDismiss: onClose,
    restoreFocus,
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const nameMissing = requireName && title.trim() === "";

  async function save(): Promise<void> {
    if (pending || busy.current || nameMissing) return;
    busy.current = true;
    setSaving(true);
    setFailed(false);
    try {
      const result = await onSave(title.trim());
      if (!mounted.current) return;
      if (result) onClose();
      else setFailed(true);
    } catch {
      if (mounted.current) setFailed(true);
    } finally {
      busy.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  return (
    <div className="session-rename-backdrop">
      <div
        ref={dialogRef}
        className="session-rename-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
      >
        <h2 id={headingId}>{heading}</h2>
        <label htmlFor={inputId}>{fieldLabel}</label>
        <input
          id={inputId}
          ref={inputRef}
          value={title}
          maxLength={256}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || isComposingKeydown(event.nativeEvent)) return;
            event.preventDefault();
            void save();
          }}
        />
        {failed ? (
          <p role="alert">
            {errorCode === "conflict"
              ? "The session changed elsewhere. Reload before saving."
              : failedText}{" "}
            <button type="button" className="btn txt sm" onClick={onReload}>
              Reload
            </button>
          </p>
        ) : null}
        <div className="session-rename-actions">
          <button
            type="button"
            className="btn alt sm"
            disabled={pending || saving || nameMissing}
            onClick={() => void save()}
          >
            Save
          </button>
          <button type="button" className="btn txt sm" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
