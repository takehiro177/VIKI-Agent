import { useEffect, useState } from "react";
import {
  type NativeAssetsApi,
  NativeAssetsApiError,
  type NativeAssetView,
  type NativeCatalog,
  type NativeSource,
} from "../../clients/profiles/nativeAssetsApi";
import { Loading } from "../Loading/Loading";
import "../Profiles/CapabilityContext.css";
import "./NativeCapabilities.css";

export interface NativeCapabilitiesProps {
  api: NativeAssetsApi;
  onManage?: (() => void) | undefined;
  /** The person searched, changed source or selected a skill. */
  onUse?: (() => void) | undefined;
}

type SourcesRead = { api: NativeAssetsApi; items: NativeSource[] | null; error: string | null };
type CatalogRead = {
  api: NativeAssetsApi;
  sourceId: string;
  catalog: NativeCatalog | null;
  error: string | null;
};

const REASONS: Record<string, string> = {
  deadline: "The read stopped at its time limit; entries may be missing.",
  entry_limit: "The entry limit was reached; entries may be missing.",
  byte_limit: "The data limit was reached; entries may be missing.",
  oversized: "Some content was too large to read in full.",
  unsafe_entry: "Some entries were skipped for safety.",
  unreadable: "Some entries could not be read.",
  changed: "Some entries changed during the read.",
  invalid_encoding: "Some text could not be decoded.",
  malformed_metadata: "Some metadata could not be read in the supported format.",
};

function errorCode(error: unknown): string {
  return error instanceof NativeAssetsApiError ? error.code : "unavailable";
}

function identity(asset: NativeAssetView): string {
  return JSON.stringify([asset.source_id, asset.relative_id]);
}

function scopeLabel(scope: NativeSource["scope"]): string {
  return scope === "workspace" ? "This vault" : "Your Claude folder";
}

/** The id is shown only where two sources would otherwise read the same. */
function sourceLabel(source: NativeSource, sources: readonly NativeSource[]): string {
  const label = scopeLabel(source.scope);
  return sources.filter((item) => item.scope === source.scope).length > 1
    ? `${label} · ${source.source_id}`
    : label;
}

export function NativeCapabilities({ api, onManage, onUse }: NativeCapabilitiesProps) {
  const [sourcesRead, setSourcesRead] = useState<SourcesRead>({ api, items: null, error: null });
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [catalogRead, setCatalogRead] = useState<CatalogRead | null>(null);
  const [sourcesRefresh, setSourcesRefresh] = useState(0);
  const [catalogRefresh, setCatalogRefresh] = useState(0);
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<{ api: NativeAssetsApi; key: string } | null>(null);

  useEffect(() => {
    void sourcesRefresh;
    const controller = new AbortController();
    setSourcesRead({ api, items: null, error: null });
    api.sources(controller.signal).then(
      (items) => {
        if (controller.signal.aborted) return;
        setSourcesRead({ api, items, error: null });
        // Keep an exact prior choice even when it disappears; let the user choose its replacement.
        setSourceId(
          (current) =>
            current ??
            (items.find((item) => item.scope === "workspace") ?? items[0])?.source_id ??
            null,
        );
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setSourcesRead({ api, items: null, error: errorCode(error) });
      },
    );
    return () => controller.abort();
  }, [api, sourcesRefresh]);

  useEffect(() => {
    void catalogRefresh;
    if (
      sourceId === null ||
      sourcesRead.api !== api ||
      !sourcesRead.items?.some((source) => source.source_id === sourceId)
    )
      return;
    const controller = new AbortController();
    setCatalogRead({ api, sourceId, catalog: null, error: null });
    api.catalog(sourceId, controller.signal).then(
      (catalog) => {
        if (!controller.signal.aborted) setCatalogRead({ api, sourceId, catalog, error: null });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setCatalogRead({ api, sourceId, catalog: null, error: errorCode(error) });
      },
    );
    return () => controller.abort();
  }, [api, sourceId, sourcesRead, catalogRefresh]);

  const sources = sourcesRead.api === api ? sourcesRead.items : null;
  const source = sources?.find((item) => item.source_id === sourceId);
  const read =
    source && catalogRead?.api === api && catalogRead.sourceId === sourceId ? catalogRead : null;
  const catalog = read?.catalog;
  const skills = catalog?.assets.filter((asset) => asset.kind === "skill");
  const needle = query.trim().toLowerCase();
  const shown = skills?.filter((asset) =>
    [asset.name, asset.description ?? "", asset.source_id, asset.relative_id].some((value) =>
      value.toLowerCase().includes(needle),
    ),
  );
  const selected =
    selection?.api === api ? shown?.find((asset) => identity(asset) === selection.key) : null;
  const sourcesError = sourcesRead.api === api ? sourcesRead.error : null;
  const error = sourcesError ?? read?.error;
  const pending = sources === null && !sourcesError;
  const unavailable = sources !== null && sources.length > 0 && !source;

  return (
    <section className="native-capabilities" aria-label="Native skills">
      <header className="capabilities-row">
        <p>Read-only Claude Code catalog. A listed skill may be unavailable in a chat.</p>
        {onManage && (
          <button type="button" className="btn alt sm" onClick={onManage}>
            Manage native capabilities
          </button>
        )}
      </header>
      <div className="capabilities-controls">
        <label>
          Source
          <select
            value={sourceId ?? ""}
            disabled={pending || sources === null}
            onChange={(event) => {
              setSourceId(event.target.value);
              setSelection(null);
              onUse?.();
            }}
          >
            {!source && (
              <option value={sourceId ?? ""}>
                {sourceId ? "Unavailable source" : "Choose a source"}
              </option>
            )}
            {sources?.map((item) => (
              <option key={item.source_id} value={item.source_id}>
                {sourceLabel(item, sources)}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="btn alt sm"
          disabled={pending}
          onClick={() => setSourcesRefresh((value) => value + 1)}
        >
          Refresh sources
        </button>
        <label>
          Search native skills
          <input
            type="search"
            placeholder="Name, description or path"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              onUse?.();
            }}
          />
        </label>
      </div>
      {pending && <Loading>Loading sources…</Loading>}
      {source && !catalog && !error && <Loading>Loading catalog…</Loading>}
      {sources?.length === 0 && <p>No sources are available.</p>}
      {unavailable && <p role="status">Selected source is unavailable. Choose another source.</p>}
      {error && (
        <div role="alert">
          <p>
            {sourcesError ? "Sources could not be read" : "Catalog could not be read"}: {error}
          </p>
          <button
            type="button"
            className="btn txt sm"
            onClick={() =>
              sourcesError
                ? setSourcesRefresh((value) => value + 1)
                : setCatalogRefresh((value) => value + 1)
            }
          >
            Retry
          </button>
        </div>
      )}
      <div className="capabilities-meta">
        <p role="status">
          {shown
            ? `Skills shown: ${shown.length} of ${skills?.length} returned`
            : "Skills shown: unknown"}
        </p>
        {catalog && (
          <>
            <p>Catalog coverage: {catalog.partial ? "partial" : "complete"}</p>
            {(catalog.partial || catalog.omitted > 0 || catalog.partial_reasons.length > 0) && (
              <details>
                <summary>Catalog read details</summary>
                <p>Omitted catalog entries: {catalog.omitted}</p>
                {catalog.partial_reasons.map((reason) => (
                  <p key={reason}>
                    {REASONS[reason] ?? "The catalog read is incomplete."} ({reason})
                  </p>
                ))}
              </details>
            )}
            {catalog.partial && (
              <button
                type="button"
                className="btn txt sm"
                onClick={() => setCatalogRefresh((value) => value + 1)}
              >
                Refresh catalog
              </button>
            )}
          </>
        )}
        {/* By id, so a source that has disappeared can still be named. */}
        {sourceId !== null && (
          <details>
            <summary>Details</summary>
            <p className="capability-context-ref">Source: {sourceId}</p>
          </details>
        )}
      </div>
      {skills?.length === 0 && (
        <p>
          {catalog?.partial
            ? "No skills were returned; this catalog is partial."
            : "No skills were returned by this complete catalog."}
        </p>
      )}
      {shown?.length === 0 && skills?.length !== 0 && <p>No returned skills match this search.</p>}
      <div className="capabilities-grid">
        {!!shown?.length && (
          <ul className="capabilities-list" aria-label="Returned native skills">
            {shown.map((asset) => (
              <li key={identity(asset)}>
                <button
                  type="button"
                  aria-pressed={selected === asset}
                  onClick={() => {
                    setSelection({ api, key: identity(asset) });
                    onUse?.();
                  }}
                >
                  <strong>{asset.name}</strong>
                  {asset.description && (
                    <span className="capabilities-description">{asset.description}</span>
                  )}
                  {/* Same-named skills can only be told apart by their exact ref. */}
                  {skills?.some((other) => other !== asset && other.name === asset.name) && (
                    <span className="capability-context-ref">Ref: {asset.relative_id}</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
        {selected && (
          <section className="capabilities-detail" aria-label="Selected skill">
            <h3>{selected.name}</h3>
            <p>{selected.description ?? "Description not reported."}</p>
            <p>From: {scopeLabel(selected.source_scope)}</p>
            <p>Model: {selected.model ?? "inherited"}</p>
            <p>Tools: {selected.tools.length ? selected.tools.join(", ") : "Not reported"}</p>
            <p>Launch from this catalog is unsupported.</p>
            {/* Keyed so the fold starts closed for each skill. */}
            <details key={identity(selected)}>
              <summary>Details</summary>
              <p className="capability-context-ref">Ref: {selected.relative_id}</p>
              <p className="capability-context-ref">Source: {selected.source_id}</p>
              <p>
                Provider: {selected.provider} · {selected.source_scope}
              </p>
              <p>Observed: {selected.observed_at}</p>
              <p className="capability-context-ref">Digest: {selected.digest}</p>
              <p>Supported fields: {selected.supported_fields.join(", ") || "None reported"}</p>
              {selected.unsupported_fields.length > 0 && (
                <p>Unsupported fields: {selected.unsupported_fields.join(", ")}</p>
              )}
            </details>
          </section>
        )}
      </div>
    </section>
  );
}
