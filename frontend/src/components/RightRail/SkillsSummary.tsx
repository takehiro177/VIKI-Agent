import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  NativeAssetsApi,
  NativeCatalog,
  NativeSource,
} from "../../clients/profiles/nativeAssetsApi";
import { Loading } from "../Loading/Loading";
import { RailSection } from "./RailSection";
import "./SkillsSummary.css";

export interface SkillsSummaryProps {
  api: NativeAssetsApi;
  contextKey: string;
  onOpen?: () => void;
  compact?: boolean;
  /** A stable consumer-owned destination; moving it does not start another read. */
  detailsHost?: HTMLElement | null;
  activity?: ReactNode;
}

interface ReadState {
  api: NativeAssetsApi;
  contextKey: string;
  stage: "sources" | "catalog" | "empty" | "error" | "ready";
  source?: NativeSource | undefined;
  catalog?: NativeCatalog | undefined;
}

interface SkillRow {
  name: string;
  description?: string | null | undefined;
  source_id: string;
  relative_id: string;
}

function matchingSkills(skills: readonly SkillRow[], query: string) {
  const needle = query.toLowerCase();
  return skills.filter((item) =>
    [item.name, item.description ?? "", item.relative_id, item.source_id].some((value) =>
      value.toLowerCase().includes(needle),
    ),
  );
}

/** The rail always browses the selected provider's catalog. */
export function SkillsBrowser({
  skills,
  query,
  setQuery,
  openHere = false,
  action,
}: {
  skills: readonly SkillRow[];
  openHere?: boolean;
  query: string;
  setQuery: (query: string) => void;
  action?: (name: string) => ReactNode;
}) {
  const panel = useRef<HTMLDetailsElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const count = skills.length;
  const shown = matchingSkills(skills, query);
  return (
    <>
      <details className="skills-browser" ref={panel}>
        <summary>Browse Skills ({count})</summary>
        <div className="skills-browser-body">
          <label>
            Search Skills
            <input
              type="search"
              ref={search}
              className="skills-browser-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <p className="skills-browser-count">
            Skills shown: {shown.length} of {count} returned
          </p>
          {shown.length === 0 ? (
            count === 0 ? null : (
              <p>No returned Skills match this search.</p>
            )
          ) : (
            <ul aria-label="Returned native Skills">
              {shown.map((item) => (
                <li
                  className="skills-browser-row"
                  key={JSON.stringify([item.source_id, item.relative_id])}
                >
                  <p>{item.name}</p>
                  {item.description && <p>{item.description}</p>}
                  {action?.(item.name)}
                  <details>
                    <summary>{openHere ? "Source" : "Location"}</summary>
                    {!openHere && <p>Ref: {item.relative_id}</p>}
                    <p>Source: {item.source_id}</p>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>
      {openHere && (
        <button
          type="button"
          className="btn txt sm"
          onClick={() => {
            if (panel.current) panel.current.open = true;
            search.current?.focus();
          }}
        >
          Open Skills
        </button>
      )}
    </>
  );
}

export function SkillsSummary({
  api,
  contextKey,
  onOpen,
  compact = false,
  detailsHost,
  activity,
}: SkillsSummaryProps) {
  const [state, setState] = useState<ReadState>({ api, contextKey, stage: "sources" });
  const latest = useRef(state);
  latest.current = state;
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const owner = { api, contextKey };
    const prior = latest.current;
    const reuse = retry > 0 && prior.api === api && prior.contextKey === contextKey;
    const retained = reuse ? prior.catalog : undefined;
    let source = reuse ? prior.source : undefined;
    setState({ ...owner, source, catalog: retained, stage: source ? "catalog" : "sources" });
    async function load() {
      try {
        if (!source) {
          const sources = await api.sources(controller.signal);
          if (controller.signal.aborted) return;
          source = sources.find((item) => item.scope === "workspace") ?? sources[0];
          if (!source) {
            setState({ ...owner, stage: "empty" });
            return;
          }
          setState({ ...owner, source, stage: "catalog" });
        }
        const catalog = await api.catalog(source.source_id, controller.signal);
        if (!controller.signal.aborted) setState({ ...owner, source, catalog, stage: "ready" });
      } catch {
        if (!controller.signal.aborted)
          setState({ ...owner, source, catalog: retained, stage: "error" });
      }
    }
    void load();
    return () => controller.abort();
  }, [api, contextKey, retry]);

  const current: ReadState =
    state.api === api && state.contextKey === contextKey
      ? state
      : { api, contextKey, stage: "sources" };
  const [query, setQuery] = useState("");
  const catalog = current.catalog;
  const source = catalog
    ? { source_id: catalog.source_id, scope: catalog.source_scope }
    : current.source;
  const skills = catalog?.assets.filter((item) => item.kind === "skill");
  const count = skills?.length;
  const shown = skills && matchingSkills(skills, query);
  const overview = compact || !!detailsHost;
  const pending = current.stage === "sources" || current.stage === "catalog";
  const canRetry = current.stage === "error" || catalog?.partial || (pending && retry > 0);
  const readStatus = catalog && current.stage !== "ready" && (
    <p>
      {current.stage === "error"
        ? "Last successful read; current catalog read failed."
        : "Last successful read; current catalog read is pending."}
    </p>
  );
  const readDetails = (
    <>
      {source && (
        <p style={{ overflowWrap: "anywhere" }}>
          {source.scope === "workspace" ? "Folder" : "User"} source: {source.source_id}
        </p>
      )}
      {current.stage === "sources" && <Loading announce={false}>Loading skill sources…</Loading>}
      {current.stage === "catalog" && !catalog && (
        <Loading announce={false}>Loading Skills catalog…</Loading>
      )}
      {current.stage === "empty" && <p>No native sources are available.</p>}
      {current.stage === "error" && (
        <p role="alert">
          {source ? "Skills catalog could not be read." : "Skill sources could not be read."}
        </p>
      )}
      {catalog && (
        <>
          {!overview && (
            <>
              <p>Skills returned: {count}</p>
              <p>Catalog coverage: {catalog.partial ? "partial" : "complete"}</p>
              {readStatus}
            </>
          )}
          {(catalog.partial || catalog.omitted > 0 || catalog.partial_reasons.length > 0) && (
            <details>
              <summary>Catalog read details</summary>
              {(catalog.partial || catalog.omitted > 0) && (
                <p>Omitted catalog entries: {catalog.omitted}</p>
              )}
              {catalog.partial_reasons.map((reason) => (
                <p key={reason}>{reason}</p>
              ))}
            </details>
          )}
          {count === 0 && (
            <p>
              {catalog.partial
                ? "No skills were returned; this catalog is partial."
                : "No skills were returned by this complete catalog."}
            </p>
          )}
        </>
      )}
    </>
  );
  return (
    <>
      <RailSection title="Skills" className={compact ? "skills-summary" : ""}>
        {activity}
        {overview ? (
          <>
            <p className="skill-catalog-status">
              <span>Skills returned: {count ?? "unknown"}</span> ·{" "}
              {catalog ? (
                <span>Catalog coverage: {catalog.partial ? "partial" : "complete"}</span>
              ) : pending ? (
                "Read pending."
              ) : current.stage === "error" ? (
                "Read failed."
              ) : (
                <span>No sources available.</span>
              )}
            </p>
            {readStatus}
            {!detailsHost && (
              <details>
                <summary>Skills details</summary>
                {readDetails}
              </details>
            )}
            {compact && !detailsHost && skills && (
              <SkillsBrowser skills={skills} query={query} setQuery={setQuery} />
            )}
          </>
        ) : (
          readDetails
        )}
        {onOpen && (
          <button type="button" className="btn txt sm" onClick={onOpen}>
            Open Skills
          </button>
        )}
        {canRetry && (
          <button
            type="button"
            className="btn txt sm"
            disabled={pending}
            onClick={() => setRetry((value) => value + 1)}
          >
            Retry
          </button>
        )}
      </RailSection>
      {detailsHost &&
        createPortal(
          <section aria-label="Native Skills details">
            {readDetails}
            <label>
              Search Skills
              <input
                type="search"
                style={{ width: "100%", boxSizing: "border-box" }}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <p>
              {shown ? (
                <>
                  Skills shown: {shown.length} of {count} returned
                </>
              ) : (
                "Skills shown: unknown"
              )}
            </p>
            {shown && shown.length === 0 && count !== 0 && (
              <p>No returned Skills match this search.</p>
            )}
            {shown && shown.length > 0 && (
              <ul aria-label="Returned native Skills">
                {shown.map((item) => (
                  <li key={JSON.stringify([item.source_id, item.relative_id])}>
                    <p>{item.name}</p>
                    {item.description && <p>{item.description}</p>}
                    <details style={{ overflowWrap: "anywhere" }}>
                      <summary>Location</summary>
                      <p>Ref: {item.relative_id}</p>
                      <p>Source: {item.source_id}</p>
                    </details>
                  </li>
                ))}
              </ul>
            )}
          </section>,
          detailsHost,
        )}
    </>
  );
}
