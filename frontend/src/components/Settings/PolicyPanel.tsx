/**
 * A vault or project root's markers, instructions, identity and the policy transition form. Used two
 * ways: inline under a project's page in Projects
 * (which passes only `workspaceId`/`api`, so the panel fetches `policy(id)` itself) and as the
 * `renderInspection` render prop the onboarding open-form supplies from this file (which already
 * holds the freshly opened folder's `PolicyInspection` from `openVault`, passed as `inspection` so
 * the panel does not re-fetch what the caller already has).
 *
 * Nothing here writes vault content: note saves happen in the Vault view, never this panel.
 * The only mutation this panel can cause is the policy transition itself, gated on
 * every `acknowledgements_required` item and the backend's own `admissible` verdict.
 */
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type {
  InstructionFile,
  PolicyInspection,
  PolicyKind,
  ShellApi,
  WorkspaceJson,
} from "../../clients/app/shellApi";
import { ShellApiError } from "../../clients/app/shellApi";
import type { Key } from "../../i18n/index";
import { errorText, t, tf } from "../../i18n/t";
import { formatBytes } from "../Data/formatBytes";
import { Icon } from "../Icon/Icon";
import { Loading } from "../Loading/Loading";
import "./Pages.css";
import "./Settings.css";

export interface PolicyPanelProps {
  workspaceId: string;
  api: ShellApi | null;
  /** Pre-loaded inspection (the onboarding open-form's `openVault` result); when given, the panel
   * renders it directly instead of calling `policy(workspaceId)` itself. */
  inspection?: PolicyInspection;
  /** Called after a successful policy change, so a caller listing workspaces elsewhere (its
   * policy chip, its revision) can re-read. */
  onChanged?: () => void;
  /** The caller's own workspace listing, used only to resolve `overlaps` and
   * `identity.inherits_from` — both bare `workspace_id`s on the wire — to a name and root the
   * user can recognise. `ProjectSettings` already holds this listing; the onboarding host does
   * not, and correctly falls back to the "not found" chip below rather than plumbing the shell
   * snapshot through a render prop just for this. */
  workspaces?: readonly WorkspaceJson[];
}

/** A bare `workspace_id` (from `overlaps` or `identity.inherits_from`) resolved against a known
 * listing, or the catalog's own "not found" chip when the id is not in it — never the raw uuid,
 * which gives the user no way to tell which workspace the "Overlapping workspaces" list (or the
 * inherited-from line) means. */
function registrationRef(id: string, workspaces: readonly WorkspaceJson[] | undefined) {
  const found = workspaces?.find((workspace) => workspace.workspace_id === id);
  if (found === undefined) return <span className="mono">{t("common.chip.not_found")}</span>;
  return (
    <>
      {found.name} <span className="mono">{found.root}</span>
    </>
  );
}

// `mcp_json` (`.mcp.json` only — `.claude/` is the separate `claude_dir` marker) applies to
// every workspace kind: the backend's own inspect_policy lists it for a vault as well as a
// code folder, and a vault's own `claude_config_present` acknowledgement reads the same marker.
const MARKER_KEYS = [
  "claude_md",
  "agents_md",
  "claude_dir",
  "mcp_json",
  "hooks",
  "git",
  "viki_manifest",
] as const;

const TRANSITIONS: Readonly<Record<PolicyKind, readonly PolicyKind[]>> = {
  ordinary: ["existing_readonly", "protected"],
  existing_readonly: ["ordinary", "protected"],
  protected: [],
};

/** A short label for an acknowledgement item code (`instructions_present`, `hooks_present`,
 * `git_present`, `claude_config_present`) — never the raw snake_case name, including in a 409
 * `acknowledgement_required`'s `extra.required` list. An unrecognised value (a future backend
 * addition) falls back to the catalog's own visible fallback, the dotted key itself, rather than
 * the raw code, so the text stays a translation, never a wire-format identifier on screen. */
function ackItemLabel(item: unknown): string {
  return t(`workspaces.ack_item.${String(item)}` as Key);
}

/** Whether the workspace this inspection describes admits vault note writes (matches the policy
 * response's `note_write`, `src/viki_agent/app/workspace_api.py`: `admits_note_writes(workspace)`):
 * `ordinary`, persistent, and bootstrap `complete` (App.tsx's write
 * grant checks the same row fields). Read from the listing row the panel already
 * receives; a caller that has no listing (the onboarding open-form) or no matching row gets the
 * conservative `false`, never a claim the Vault view cannot back up. */
function admitsNoteWrites(
  policy: PolicyKind,
  workspaceId: string,
  workspaces: readonly WorkspaceJson[] | undefined,
): boolean {
  if (policy !== "ordinary") return false;
  const row = workspaces?.find((workspace) => workspace.workspace_id === workspaceId);
  return row?.persistent === true && row.bootstrap === "complete";
}

/** Whether the workspace row's own `bootstrap` is `"pending"` — the case where writes are not
 * admitted because setup has not finished, distinct from `read_only_notes` (a folder VIKI never
 * writes to at all). No row to check gives `false`, the same conservative fallback as
 * `admitsNoteWrites`. */
function bootstrapPending(
  workspaceId: string,
  workspaces: readonly WorkspaceJson[] | undefined,
): boolean {
  const row = workspaces?.find((workspace) => workspace.workspace_id === workspaceId);
  return row?.bootstrap === "pending";
}

function targetAdmissible(
  target: PolicyKind,
  admissible: PolicyInspection["admissible"],
): { ok: boolean; reason: string | null } {
  if (target === "ordinary") return { ok: admissible.ordinary, reason: admissible.reason };
  if (target === "protected") return { ok: admissible.protected, reason: admissible.reason };
  return { ok: true, reason: null };
}

/** The server's preview holds this many bytes of a file at most (`workspaces.HEAD_BYTES`). */
const HEAD_BYTES = 4096;

function InstructionRow({ file }: { file: InstructionFile }) {
  return (
    <li className="policy-instruction">
      <span className="mono">{file.path}</span>
      <span className="policy-instruction-bytes">{formatBytes(file.bytes)}</span>
      {file.too_large ? (
        <span className="chip dim">{t("workspaces.instruction.too_large")}</span>
      ) : null}
      {file.sha256 !== null ? <span className="mono">{file.sha256.slice(0, 12)}</span> : null}
      {file.head !== null ? (
        <details>
          <summary>
            {file.bytes > HEAD_BYTES
              ? `Preview the first 4 KB of ${file.path}`
              : `Preview ${file.path}`}
          </summary>
          <pre className="policy-instruction-head mono">{file.head}</pre>
        </details>
      ) : null}
    </li>
  );
}

export function PolicyPanel({
  workspaceId,
  api,
  inspection: seeded,
  onChanged,
  workspaces,
}: PolicyPanelProps) {
  const matchingSeed = seeded?.workspace_id === workspaceId ? seeded : undefined;
  const [inspection, setInspection] = useState<PolicyInspection | null>(matchingSeed ?? null);
  const [loadError, setLoadError] = useState<ShellApiError | null>(null);
  const [target, setTarget] = useState<PolicyKind | null>(null);
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<ShellApiError | null>(null);
  // setPolicy's own truthful `note_write`, held only until the next fresh load (a new workspace
  // or api instance): overrides the listing-row lookup so the sentence below updates the moment
  // an apply resolves, without waiting on the caller to re-pass a refreshed `workspaces` listing.
  const [applyNoteWrite, setApplyNoteWrite] = useState<boolean | null>(null);

  const generation = useRef(0);
  const applying = useRef(false);
  const [refreshing, setRefreshing] = useState(false);

  const reload = useCallback(() => {
    if (api === null) return;
    const mine = ++generation.current;
    applying.current = false;
    setSubmitting(false);
    setLoadError(null);
    setTarget(null);
    setChecked(new Set());
    setRefreshing(true);
    api.policy(workspaceId).then(
      (value) => {
        if (generation.current !== mine) return;
        if (value.workspace_id === workspaceId) setInspection(value);
        else setLoadError(new ShellApiError(0, "invalid_response"));
        setRefreshing(false);
      },
      (error: unknown) => {
        if (generation.current !== mine) return;
        setLoadError(error instanceof ShellApiError ? error : new ShellApiError(0, "unavailable"));
        setRefreshing(false);
      },
    );
  }, [api, workspaceId]);

  // Clear choices before the new folder can receive input. Retire pending loads and
  // submissions even if the panel switches away and then back to the same workspace.
  useLayoutEffect(() => {
    generation.current++;
    applying.current = false;
    setSubmitting(false);
    setRefreshing(false);
    setApplyNoteWrite(null);
    setTarget(null);
    setChecked(new Set());
    setLoadError(null);
    setSubmitError(null);
    setInspection(matchingSeed ?? null);
    if (matchingSeed === undefined) reload();
    return () => {
      generation.current++;
    };
  }, [reload, matchingSeed]);

  // Keep a failed refresh visible even when the last inspection is still on screen.
  // A retry must get a new inspection before the user can make another choice.
  const loadFailure =
    loadError === null ? null : (
      <>
        <p className="settings-error" role="alert">
          {errorText(loadError)}
        </p>
        <button type="button" className="btn alt sm" onClick={reload}>
          {t("common.button.retry")}
        </button>
      </>
    );
  if (inspection === null) {
    return loadFailure ?? <Loading className="policy-loading">{t("common.state.loading")}</Loading>;
  }

  const isCode = workspaces?.find((row) => row.workspace_id === workspaceId)?.kind === "code";
  // A code folder has only the trust pair: Protected is a vault target with no way back.
  const targets = isCode
    ? TRANSITIONS[inspection.policy].filter((kind) => kind !== "protected")
    : TRANSITIONS[inspection.policy];
  const required = inspection.acknowledgements_required;
  const allChecked = required.every((item) => checked.has(item));
  const editable =
    api !== null && inspection.workspace_id === workspaceId && !refreshing && loadError === null;
  const canApply =
    editable &&
    !submitting &&
    allChecked &&
    target !== null &&
    targets.includes(target) &&
    targetAdmissible(target, inspection.admissible).ok;

  function toggleAck(item: string): void {
    setChecked((previous) => {
      const next = new Set(previous);
      if (next.has(item)) next.delete(item);
      else next.add(item);
      return next;
    });
  }

  function chooseTarget(kind: PolicyKind, enabled: boolean): void {
    if (!enabled || !editable || applying.current) return;
    setTarget(kind);
    setChecked(new Set());
    setSubmitError(null);
  }

  async function apply(): Promise<void> {
    if (api === null || inspection === null || target === null || !canApply || applying.current)
      return;
    const mine = generation.current;
    applying.current = true;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const result = await api.setPolicy(
        crypto.randomUUID(),
        workspaceId,
        inspection.policy_revision,
        target,
        [...checked],
        ...(inspection.digest === undefined ? [] : [inspection.digest]),
      );
      // The change is made, so its owner hears of it even when this panel is closed by now.
      onChanged?.();
      if (generation.current !== mine) return;
      setApplyNoteWrite(result.note_write);
      setTarget(null);
      setChecked(new Set());
      reload();
    } catch (error) {
      const failure = error instanceof ShellApiError ? error : new ShellApiError(0, "unavailable");
      // With no answer the change may be made, and a retry on the old revision would be refused.
      const unheard = failure.status === 0;
      if (unheard) onChanged?.();
      if (generation.current !== mine) return;
      setSubmitError(failure);
      if (unheard || failure.code === "stale_inspection") reload();
    } finally {
      if (generation.current === mine) {
        applying.current = false;
        setSubmitting(false);
      }
    }
  }

  return (
    <div className="policy-panel">
      {loadFailure}
      {submitError !== null ? (
        <p className="settings-error" role="alert">
          {submitError.code === "acknowledgement_required" &&
          Array.isArray(submitError.extra.required)
            ? tf("error.acknowledgement_required", {
                required: submitError.extra.required.map(ackItemLabel).join(", "),
              })
            : submitError.status === 0
              ? t("error.no_answer")
              : errorText(submitError)}
          {submitError.code === "stale_revision" && loadError === null ? (
            <button
              type="button"
              className="btn alt sm"
              onClick={() => {
                setSubmitError(null);
                reload();
              }}
            >
              {t("common.button.retry")}
            </button>
          ) : null}
        </p>
      ) : null}

      <ul className="policy-markers">
        {MARKER_KEYS.map((key) => {
          const present = inspection.markers[key] === true;
          return (
            <li key={key} data-present={present}>
              <span className="policy-marker-mark" aria-hidden="true">
                {present ? <Icon name="check" size={12} /> : null}
              </span>{" "}
              {t(`workspaces.marker.${key}`)}{" "}
              <span className="sr-only">
                {present ? t("workspaces.marker.present") : t("workspaces.marker.absent")}
              </span>
            </li>
          );
        })}
      </ul>

      {inspection.instructions.length > 0 ? (
        <ul className="policy-instructions">
          {inspection.instructions.map((file) => (
            <InstructionRow key={file.path} file={file} />
          ))}
        </ul>
      ) : null}

      <dl className="settings-facts">
        <div>
          <dt>{t("workspaces.identity.established")}</dt>
          <dd>
            {inspection.identity.established === true
              ? t("workspaces.marker.present")
              : t("workspaces.marker.absent")}
          </dd>
        </div>
        <div>
          <dt>{t("workspaces.identity.git_root_oids")}</dt>
          <dd>{String(inspection.identity.git_root_oids ?? 0)}</dd>
        </div>
        <div>
          <dt>{t("workspaces.identity.inherits_from")}</dt>
          <dd>
            {inspection.identity.inherits_from === null ||
            inspection.identity.inherits_from === undefined
              ? "—"
              : registrationRef(String(inspection.identity.inherits_from), workspaces)}
          </dd>
        </div>
      </dl>

      {inspection.overlaps.length > 0 ? (
        <section>
          <h3>{t("workspaces.overlaps.title")}</h3>
          <ul>
            {inspection.overlaps.map((id) => (
              <li key={id}>{registrationRef(id, workspaces)}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {inspection.excluded_from_writes.length > 0 ? (
        <section>
          <h3>{t(isCode ? "workspaces.excluded.title_code" : "workspaces.excluded.title")}</h3>
          <ul>
            {inspection.excluded_from_writes.map((path) => (
              <li key={path} className="mono">
                {path}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {isCode ? (
        inspection.policy === "existing_readonly" ? (
          <p>{t("workspaces.code.untrusted_note")}</p>
        ) : inspection.policy === "ordinary" ? (
          <ul>
            {(
              [
                "workspaces.code.trusted_note",
                "workspaces.code.trust_writes",
                "workspaces.code.trust_loads",
                "workspaces.code.trust_sandbox",
              ] as const
            ).map((key) => (
              <li key={key}>{t(key)}</li>
            ))}
          </ul>
        ) : null
      ) : inspection.policy === "ordinary" ? (
        (applyNoteWrite ?? admitsNoteWrites(inspection.policy, workspaceId, workspaces)) ? (
          <p>{t("workspaces.policy.edit_in_vault")}</p>
        ) : bootstrapPending(workspaceId, workspaces) ? (
          <p>{t("workspaces.policy.bootstrap_pending")}</p>
        ) : (
          <p>{t("workspaces.policy.read_only_notes")}</p>
        )
      ) : null}

      {inspection.policy === "protected" ? (
        // A project's Settings tab says why above this panel.
        isCode ? null : (
          <p>{t("workspaces.policy.protected_locked")}</p>
        )
      ) : (
        <fieldset className="policy-form">
          <legend>{t("workspaces.policy.form_title")}</legend>
          <div className="policy-targets">
            {targets.map((kind) => {
              const { ok, reason } = targetAdmissible(kind, inspection.admissible);
              const reasonId = `policy-target-reason-${workspaceId}-${kind}`;
              const reasonText =
                reason === null
                  ? null
                  : reason === "protected_overlap"
                    ? t("error.protected_overlap")
                    : t(`workspaces.admissible.${reason}` as Key);
              return (
                <span key={kind}>
                  <button
                    type="button"
                    className="btn alt sm"
                    aria-pressed={target === kind}
                    aria-disabled={!ok || !editable || submitting}
                    aria-describedby={ok || reasonText === null ? undefined : reasonId}
                    title={ok ? undefined : (reasonText ?? undefined)}
                    onClick={() => chooseTarget(kind, ok)}
                  >
                    {isCode && kind === "ordinary"
                      ? t("workspaces.code.trust")
                      : isCode && kind === "existing_readonly"
                        ? t("workspaces.code.untrust")
                        : t(`workspaces.policy.${kind}`)}
                  </button>
                  {!ok && reasonText !== null ? (
                    <span id={reasonId} className="sr-only">
                      {reasonText}
                    </span>
                  ) : null}
                </span>
              );
            })}
          </div>

          {target !== null ? (
            <div className="policy-acknowledgements">
              {target === "protected" ? <p>{t("workspaces.policy.protected_final")}</p> : null}
              {required.map((item) => (
                <label key={item}>
                  <input
                    type="checkbox"
                    checked={checked.has(item)}
                    disabled={submitting || !editable}
                    onChange={() => toggleAck(item)}
                  />
                  {t(`workspaces.ack.${item}` as Key)}
                </label>
              ))}
              <button
                type="button"
                className="btn go sm"
                aria-disabled={!canApply}
                onClick={() => {
                  if (canApply) void apply();
                }}
              >
                {t("common.button.apply")}
              </button>
            </div>
          ) : null}
        </fieldset>
      )}
    </div>
  );
}
