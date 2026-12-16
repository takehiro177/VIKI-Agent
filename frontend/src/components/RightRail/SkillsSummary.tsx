import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  NativeAssetsApi,
  NativeCatalog,
  NativeSource,
} from "../../clients/profiles/nativeAssetsApi";
import { isSkillPath } from "../../state/skillProposalsApi";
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

function matchingSkills<T extends SkillRow>(skills: readonly T[], query: string) {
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

/** Resolve the active vault's exact skill paths for Connectors and Decision suggestions. */
export async function readVaultSkills(
  api: NativeAssetsApi,
  workspaceId: string,
  signal: AbortSignal,
) {
  const sourceId = `claude:workspace:${workspaceId}`;
  const catalog = await api.catalog(sourceId, signal);
  if (
    catalog.source_id !== sourceId ||
    catalog.source_scope !== "workspace" ||
    catalog.provider !== "claude"
  )
    throw new Error("Unavailable vault skill catalog");
  const skills = catalog.assets
    .filter(
      (item) =>
        item.source_id === sourceId &&
        item.source_scope === "workspace" &&
        item.provider === "claude" &&
        item.kind === "skill" &&
        isSkillPath(item.name, item.relative_id),
    )
    .map(({ name, relative_id, description }) => ({
      source_id: sourceId,
      name,
      description,
      relative_id,
      request: `Use the skill at .claude/${relative_id} for this task.`,
    }));
  return { workspaceId, skills, partial: catalog.partial };
}

/** A separate opt-in reference to a file, never a native Codex skill or a personal source. */
export function VaultSkillReferences({
  api,
  workspaceId,
  insert,
}: {
  api: NativeAssetsApi;
  workspaceId: string;
  insert: (request: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<
    Awaited<ReturnType<typeof readVaultSkills>> | "error" | null
  >(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry triggers a fresh catalog read.
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setResult(null);
    readVaultSkills(api, workspaceId, controller.signal).then(
      (catalog) => {
        if (!controller.signal.aborted) setResult(catalog);
      },
      () => {
        if (!controller.signal.aborted) setResult("error");
      },
    );
    return () => controller.abort();
  }, [api, workspaceId, open, retry]);

  const catalog =
    result && result !== "error" && result.workspaceId === workspaceId ? result : null;
  const skills = catalog?.skills;
  const shown = matchingSkills(skills ?? [], query);
  return (
    <details className="skills-browser" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Vault skills by path</summary>
      <p>
        Add a request to use a Claude Code skill file in this vault. Review it before sending. This
        does not install a Codex skill.
      </p>
      {result === "error" ? (
        <>
          <p>Could not read this vault’s skills.</p>
          <button type="button" className="btn txt sm" onClick={() => setRetry((n) => n + 1)}>
            Retry
          </button>
        </>
      ) : catalog && skills ? (
        <div className="skills-browser-body">
          {catalog.partial && <p>The vault skill list is incomplete.</p>}
          {skills.length > 0 ? (
            <label>
              Search vault skills
              <input
                type="search"
                className="skills-browser-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
          ) : null}
          {shown.length === 0 ? (
            <p>
              {skills.length ? "No matching vault skills." : "No vault skills available by path."}
            </p>
          ) : (
            <ul aria-label="Vault skills by path">
              {shown.map(({ name, relative_id, request }) => (
                <li className="skills-browser-row" key={relative_id}>
                  <p>.claude/{relative_id}</p>
                  <button
                    type="button"
                    className="btn txt sm"
                    aria-label={`Use ${name} by path`}
                    onClick={() => insert(request)}
                  >
                    Use by path
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : open ? (
        <Loading announce={false}>Reading vault skills…</Loading>
      ) : null}
    </details>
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
