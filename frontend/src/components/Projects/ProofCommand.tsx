import { useState } from "react";
import { ShellApiError } from "../../clients/app/shellApi";
import { errorText, t } from "../../i18n/t";
import type { ShellStore } from "../../state/shell";

export const PROOF_COMMANDS = "bots.proof_commands";
type Policy = { command: string[]; timeout_s: number; workflows: boolean };

function validPolicy(value: unknown): value is Policy {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    "command" in value &&
    Array.isArray(value.command) &&
    value.command.length > 0 &&
    value.command.length <= 64 &&
    value.command.every(
      (arg) =>
        typeof arg === "string" &&
        arg.trim() &&
        [...arg].length <= 1024 &&
        [...arg].every((ch) => ch.charCodeAt(0) >= 32),
    ) &&
    "timeout_s" in value &&
    typeof value.timeout_s === "number" &&
    Number.isInteger(value.timeout_s) &&
    value.timeout_s > 0 &&
    value.timeout_s <= 3600 &&
    "workflows" in value &&
    typeof value.workflows === "boolean"
  );
}

export function proofPolicies(raw: unknown): Map<string, Policy> | null {
  if (typeof raw !== "string") return null;
  try {
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return null;
    const result = new Map<string, Policy>();
    for (const [id, entry] of Object.entries(saved)) {
      if (!validPolicy(entry)) return null;
      result.set(id, entry);
    }
    return result;
  } catch {
    return null;
  }
}

/** Each line is one literal argument, including spaces. There is no shell or token expansion. */
export function ProofCommand({
  project,
  raw,
  store,
  disabled,
}: {
  project: string;
  raw: string;
  store: ShellStore;
  disabled: boolean;
}) {
  const policies = proofPolicies(raw);
  const current = policies?.get(project);
  const [command, setCommand] = useState(current?.command.join("\n") ?? "");
  const [timeout, setTimeoutValue] = useState(String(current?.timeout_s ?? 600));
  const [workflows, setWorkflows] = useState(current?.workflows ?? false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next: Policy = {
    command: command.trimEnd().split("\n"),
    timeout_s: Number(timeout),
    workflows,
  };
  const clear = !command.trim();
  const stopped = disabled || saving || policies === null;
  async function save() {
    if (stopped || !policies || (!clear && !validPolicy(next))) return;
    if (clear) policies.delete(project);
    else policies.set(project, next);
    setSaving(true);
    setError(null);
    try {
      if (store.getSnapshot().settings?.effective[PROOF_COMMANDS] !== raw)
        throw new ShellApiError(409, "conflict");
      await store.patch({ [PROOF_COMMANDS]: JSON.stringify(Object.fromEntries(policies)) });
    } catch (error) {
      setError(
        error instanceof ShellApiError ? errorText(error) : t("projects.settings.proof_error"),
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="settings-card">
      <h3>{t("projects.settings.proof_title")}</h3>
      <p className="settings-row-desc">{t("projects.settings.proof_desc")}</p>
      <label className="settings-row-label">
        {t("projects.settings.proof_command")}
        <textarea
          className="settings-text"
          rows={4}
          spellCheck={false}
          value={command}
          placeholder={"python\n-m\nunittest\ntest_behavior"}
          disabled={stopped}
          onChange={(event) => setCommand(event.target.value)}
        />
      </label>
      <label className="settings-row-label">
        {t("projects.settings.proof_timeout")}
        <input
          type="number"
          min={1}
          max={3600}
          step={1}
          disabled={stopped}
          value={timeout}
          onChange={(event) => setTimeoutValue(event.target.value)}
        />
      </label>
      <label className="settings-row-label">
        <input
          type="checkbox"
          disabled={stopped}
          checked={workflows}
          onChange={(event) => setWorkflows(event.target.checked)}
        />
        {t("projects.settings.proof_workflows")}
      </label>
      <div className="settings-actions">
        <button
          className="btn alt sm"
          type="button"
          disabled={stopped || (clear ? !current : !validPolicy(next))}
          onClick={() => void save()}
        >
          {t(clear && current ? "projects.settings.proof_clear" : "projects.settings.proof_save")}
        </button>
      </div>
      {error || !policies ? (
        <p className="settings-error" role="alert">
          {error ?? t("projects.settings.proof_error")}
        </p>
      ) : null}
    </section>
  );
}
