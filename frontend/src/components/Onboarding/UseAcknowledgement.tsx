/**
 * The checklist a vault select's own 409 `acknowledgement_required` renders: one checkbox per
 * item in `extra.required` (`useVaultAction.ts`'s `needs_ack` outcome), and a "Use this folder"
 * button that stays disabled until every one is ticked. The caller owns what happens next — this
 * component only reports that the owner ticked every box.
 */
import { useState } from "react";
import type { Key } from "../../i18n/index";
import { t } from "../../i18n/t";

export interface UseAcknowledgementProps {
  required: readonly string[];
  busy: boolean;
  onUse: () => void;
}

/** `workspaces.use_ack.<item>` when the catalog has a row for it; otherwise the generic
 * `workspaces.use_ack.unknown_item` row. Never the raw wire code and never the dotted key itself
 * (unlike `PolicyPanel.tsx`'s own `ackItemLabel`, which falls back to the dotted key): a server
 * item newer than this catalog still reads as an English sentence, and the item still renders
 * and can be ticked, so a newer server never leaves the button stuck. */
function itemLabel(item: string): string {
  const key = `workspaces.use_ack.${item}` as Key;
  const value = t(key);
  return value === key ? t("workspaces.use_ack.unknown_item" as Key) : value;
}

export function UseAcknowledgement({ required, busy, onUse }: UseAcknowledgementProps) {
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const allChecked = required.every((item) => checked.has(item));

  function toggle(item: string): void {
    setChecked((previous) => {
      const next = new Set(previous);
      if (next.has(item)) next.delete(item);
      else next.add(item);
      return next;
    });
  }

  return (
    <fieldset className="use-acknowledgement">
      <legend>{t("workspaces.use_ack.title")}</legend>
      {required.map((item) => (
        <label key={item}>
          <input
            type="checkbox"
            checked={checked.has(item)}
            disabled={busy}
            onChange={() => toggle(item)}
          />
          {itemLabel(item)}
        </label>
      ))}
      <button
        type="button"
        className="btn go"
        aria-disabled={!allChecked || busy}
        onClick={() => {
          if (allChecked && !busy) onUse();
        }}
      >
        {t("workspaces.use_ack.use")}
      </button>
    </fieldset>
  );
}
