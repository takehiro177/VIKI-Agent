/** Native folder selection. Only a new folder's single name is editable. */
import { type KeyboardEvent, type ReactElement, useState } from "react";
import { ShellApiError } from "../../clients/app/shellApi";
import { errorText, t } from "../../i18n/t";
import { pickerReasonText, useFolderPicker } from "./FolderPicker";
import "./Onboarding.css";

/** React's synthetic `KeyboardEvent` has no `isComposing` of its own — it lives on
 * `nativeEvent` (Composer.tsx / Cards.tsx keep the same local copy rather than importing one
 * another's `ime.ts`; this is that same small predicate,
 * copied here for the same reason). `keyCode === 229` covers the IME/browser pairs that send
 * that instead of `isComposing`. */
export function isComposingKeydown(event: KeyboardEvent<HTMLElement>): boolean {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

export interface PathFormProps {
  id: string;
  label: string;
  externalLabel?: boolean;
  describedById?: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  onEnter: () => void;
  error?: string | undefined;
  exampleText?: string | undefined;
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
  onBlur,
  onEnter,
  error,
  exampleText,
  disabled = false,
  browse = false,
}: PathFormProps): ReactElement {
  const picker = useFolderPicker();
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const showBrowse = browse && picker !== null;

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
  const exampleId = `${id}-example`;
  const describedBy =
    error !== undefined ? errorId : exampleText !== undefined ? exampleId : describedById;
  const input = (
    <input
      id={id}
      type="text"
      spellCheck={false}
      autoComplete="off"
      maxLength={4096}
      value={value}
      readOnly={browse}
      placeholder={browse ? "Choose a folder" : undefined}
      title={browse ? value : undefined}
      disabled={disabled}
      aria-invalid={error !== undefined}
      {...(describedBy !== undefined ? { "aria-describedby": describedBy } : {})}
      onChange={browse ? undefined : (event) => onChange(event.target.value)}
      onBlur={onBlur}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || isComposingKeydown(event)) return;
        event.preventDefault();
        if (showBrowse && !value) void handleBrowse();
        else onEnter();
      }}
    />
  );
  return (
    <div className="path-form-field">
      {!externalLabel && <label htmlFor={id}>{label}</label>}
      {showBrowse ? (
        <div className="path-picker">
          {input}
          <button
            type="button"
            className="btn alt sm"
            disabled={disabled || picking}
            onClick={() => {
              if (picking) return;
              void handleBrowse();
            }}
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
      {exampleText !== undefined ? (
        <p id={exampleId} className="path-example mono">
          {exampleText}
        </p>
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
