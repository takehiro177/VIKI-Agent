import { useContext, useEffect, useState } from "react";
import { lastConnections } from "../../clients/app/connectionListing";
import {
  type ModelConnection,
  ModelConnectionsContext,
} from "../../clients/app/modelConnectionsApi";
import { t } from "../../i18n/t";
import "./ModelConnections.css";

export function ModelDefaultField({
  value,
  labelId,
  disabled,
  saving = false,
  onChange,
}: {
  value: unknown;
  labelId: string;
  disabled: boolean;
  /** A save of this key is queued or running. */
  saving?: boolean;
  onChange: (value: string | null) => void;
}) {
  const api = useContext(ModelConnectionsContext);
  const [connections, setConnections] = useState<ModelConnection[]>(
    () => (api ? lastConnections(api)?.connections : undefined) ?? [],
  );
  const external = typeof value === "string" && value.startsWith("viki-llm/");
  const committed = typeof value === "string" && !external ? value : "";
  // `edited`: typed since the last save. An earlier save's answer must not replace that.
  const [field, setField] = useState({ seed: value, draft: committed, edited: false });
  if (field.seed !== value) {
    const wasExternal = typeof field.seed === "string" && field.seed.startsWith("viki-llm/");
    const follow = external || wasExternal || (!field.edited && field.draft === (field.seed ?? ""));
    setField({
      seed: value,
      draft: follow ? committed : field.draft,
      edited: !follow && field.edited,
    });
  }
  useEffect(() => {
    const controller = new AbortController();
    if (api)
      void api
        .list(controller.signal)
        .then((listing) => {
          if (!controller.signal.aborted) setConnections(listing.connections);
        })
        .catch(() => undefined);
    return () => controller.abort();
  }, [api]);
  function commit() {
    const typed = field.draft.trim();
    // An emptied box goes back to following the document: it shows the inherited model.
    const draft = typed || committed;
    setField({ seed: value, draft, edited: false });
    if (typed !== committed || (saving && field.edited)) onChange(typed || null);
  }
  return (
    <div className="llm-default">
      <select
        className="input"
        aria-labelledby={labelId}
        disabled={disabled}
        value={external ? (value as string) : "native"}
        onChange={(event) => onChange(event.target.value === "native" ? null : event.target.value)}
      >
        <option value="native">{t("llm.native")}</option>
        {external && !connections.some((row) => row.model_ref === value) && (
          <option value={value as string}>{t("llm.current_connection")}</option>
        )}
        {connections.map((row) => (
          <option key={row.id} value={row.model_ref}>
            {row.name} · {row.model}
          </option>
        ))}
      </select>
      {!external && (
        <input
          className="input"
          aria-label={t("llm.model")}
          disabled={disabled}
          value={field.draft}
          maxLength={1024}
          onChange={(event) => setField({ seed: value, draft: event.target.value, edited: true })}
          onBlur={commit}
          onKeyDown={(event) => {
            // The IME's Enter commits a conversion and is never a save (the composer's rule).
            if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229)
              return;
            event.preventDefault();
            commit();
          }}
        />
      )}
      <p className="settings-row-desc">{t("llm.configure")}</p>
    </div>
  );
}
