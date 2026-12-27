import { type ReactElement, useState } from "react";
import { ShellApiError } from "../../clients/app/shellApi";
import { errorText, t } from "../../i18n/t";
import { isComposingKeydown } from "../Composer/ime";
import { pickerReasonText, useFolderPicker } from "./FolderPicker";
import "./Onboarding.css";

export interface PathFormProps {
  id: string;
  label: string;
  externalLabel?: boolean;
  describedById?: string;
  value: string;
  onChange: (value: string) => void;
  onEnter: () => void;
  error?: string | undefined;
  disabled?: boolean;
  browse?: boolean;
}

export function PathForm({
  id,
  label,
  externalLabel = false,
  describedById,
  value,
  onChange,
  onEnter,
  error,
  disabled = false,
  browse = false,
}: PathFormProps): ReactElement {
  const picker = useFolderPicker();
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const canBrowse = browse && picker?.status.available === true;

  async function handleBrowse(): Promise<void> {
    if (picker === null || picking || disabled) return;
    setPicking(true);
    setPickError(null);
    try {
      // Single pick: this field holds exactly one path. Cancel answers with [], which does
      // nothing — the field keeps whatever it already had, not an error.
      const paths = await picker.pick(label, false);
      const picked = paths[0];
      if (picked !== undefined) onChange(picked);
    } catch (caught) {
      const shellError =
        caught instanceof ShellApiError ? caught : new ShellApiError(0, "unavailable");
      setPickError(errorText(shellError));
    } finally {
      setPicking(false);
    }
  }

  const errorId = `${id}-error`;
  const describedBy = error !== undefined ? errorId : describedById;
  const input = (
    <input
      id={id}
      type="text"
      spellCheck={false}
      autoComplete="off"
      maxLength={4096}
      value={value}
      readOnly={canBrowse}
      placeholder={canBrowse ? "Choose a folder" : undefined}
      title={browse ? value : undefined}
      disabled={disabled}
      aria-invalid={error !== undefined}
      {...(describedBy !== undefined ? { "aria-describedby": describedBy } : {})}
      onChange={canBrowse ? undefined : (event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || isComposingKeydown(event.nativeEvent)) return;
        event.preventDefault();
        if (canBrowse && !value) void handleBrowse();
        else onEnter();
      }}
    />
  );
  return (
    <div className="path-form-field">
      {!externalLabel && <label htmlFor={id}>{label}</label>}
      {canBrowse ? (
        <div className="path-picker">
          {input}
          <button
            type="button"
            className="btn alt sm"
            disabled={disabled || picking}
            onClick={() => void handleBrowse()}
          >
            {t("onboarding.picker.browse")}
          </button>
        </div>
      ) : (
        input
      )}
      {browse && picker?.status.reason && !pickError ? (
        <p className="settings-note">{pickerReasonText(picker.status.reason)}</p>
      ) : null}
      {error !== undefined ? (
        <p id={errorId} className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {pickError !== null ? (
        <p className="field-error" role="alert">
          {pickError}
        </p>
      ) : null}
    </div>
  );
}
