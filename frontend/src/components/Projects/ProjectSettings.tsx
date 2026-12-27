/** A project's Settings tab: Trust (the policy panel), the Share with vault chats switch (writes
 * `chat.workspace_ids`, at most `MAX_SHARED`), the Bots work on their own switch (writes
 * `bots.auto_projects`), the Claude account and Remove from list. */
import { type ReactElement, useId, useLayoutEffect, useRef, useState } from "react";
import type { ShellApi, WorkspaceJson } from "../../clients/app/shellApi";
import { ShellApiError } from "../../clients/app/shellApi";
import type { CommandState } from "../../commands";
import type { Key } from "../../i18n/index";
import { errorText, t, tf } from "../../i18n/t";
import { protectionOf } from "../../state/projects";
import { MAX_SHARED, pruned, shareable, sharedIds, withShare } from "../../state/sharedProjects";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import { ConfirmDialog } from "../Dialog/ConfirmDialog";
import { ClaudeAccountPicks } from "../Settings/ClaudeAccountPicks";
import { accountPicking, offersPick } from "../Settings/claudeAccounts";
import "../Settings/Pages.css";
import { PolicyPanel } from "../Settings/PolicyPanel";
import { describedBy, ReasonHint, reasonTitle } from "../Settings/ReasonHint";
import "../Settings/Settings.css";

import { PROOF_COMMANDS, ProofCommand, proofPolicies } from "./ProofCommand";

const SHARE_KEY = "chat.workspace_ids";
const AUTO_KEY = "bots.auto_projects";
// Each lost try means another change was saved in between.
const DROP_TRIES = 3;

export interface ProjectSettingsProps {
  /** The project's folder, as the listing holds it. */
  folder: WorkspaceJson;
  api: ShellApi | null;
  store: ShellStore;
  /** The shell snapshot: its settings hold the share list and account picks, its listing is what
   * a share write and a removal prune against. */
  snapshot: ShellSnapshot;
  /** True while a "Trust this project" request waits: focus moves to the panel's trust button
   * once, then `onFocusDone` is called. A trusted, protected or missing project has no such button,
   * so it reports done at once. Pass a stable `onFocusDone`. */
  focusTrust?: boolean;
  onFocusDone?: () => void;
  /** Called after the project left the list (a 404 counts: it is already gone). */
  onRemoved?: () => void;
}

/** One state chip: protected first since it is never trust-gated, then whether the folder is
 * there at all, then its trust. */
function stateChip(folder: WorkspaceJson): string {
  if (folder.policy === "protected") return t("workspaces.policy.protected");
  if (!folder.root_available) return t("projects.folder_gone");
  return t(folder.policy === "ordinary" ? "projects.page.trusted" : "projects.not_trusted");
}

/** The line under the chip: where this project stands. */
function stateLine(folder: WorkspaceJson): string {
  if (!folder.root_available) return t("projects.why.missing");
  if (protectionOf(folder) === "matched") return t("projects.why.protected_match");
  return t(folder.policy === "ordinary" ? "projects.page.trusted_line" : untrustedReason(folder));
}

/** Why a project that is not trusted takes no work. */
function untrustedReason(folder: WorkspaceJson): Key {
  if (!folder.root_available) return "projects.why.missing";
  return folder.policy === "protected" ? "projects.why.protected" : "projects.why.untrusted";
}

/** Why the switch is off, most specific first: the project's own state, then a blocked settings
 * document or a write in flight, then the cap (which only stops a new share: a shared project
 * stays on so it can still be turned off). `null` means enabled. */
function shareReason(
  folder: WorkspaceJson,
  checked: boolean,
  atCap: boolean,
  blocked: boolean,
): Key | null {
  if (!shareable(folder)) return untrustedReason(folder);
  if (blocked) return "error.read_only";
  if (!checked && atCap) return "projects.settings.share_cap";
  return null;
}

export function ProjectSettings({
  folder,
  api,
  store,
  snapshot,
  focusTrust = false,
  onFocusDone,
  onRemoved,
}: ProjectSettingsProps): ReactElement {
  const ids = useId();
  const id = folder.workspace_id;
  const trustRef = useRef<HTMLElement>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  const [writing, setWriting] = useState(false);
  const [shareError, setShareError] = useState<ShellApiError | null>(null);
  const [autoError, setAutoError] = useState<ShellApiError | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  const listed = snapshot.workspaces?.workspaces ?? [];
  // This page's own row always counts, even before the listing carries it.
  const rows = [folder, ...listed.filter((row) => row.workspace_id !== id)];
  const stored = sharedIds(snapshot.settings?.effective[SHARE_KEY]);
  // One count for the cap and for "n of 3": the ids a write keeps, so a shared project whose
  // folder is missing still holds its place.
  const sharedCount = pruned(stored, rows).length;
  const checked = shareable(folder) && stored.includes(id);
  const blocked = writing || snapshot.settings === null || snapshot.settings.read_only;
  const reason = shareReason(folder, checked, sharedCount >= MAX_SHARED, blocked);
  const shareState: CommandState = { enabled: reason === null, reason };
  const reasonId = `${ids}-share-reason`;
  const titleId = `${ids}-share-title`;
  const descId = `${ids}-share-desc`;
  const proof = snapshot.settings?.effective[PROOF_COMMANDS];
  const autoStored = sharedIds(snapshot.settings?.effective[AUTO_KEY]);
  const autoChecked = shareable(folder) && autoStored.includes(id);
  const autoReason = shareable(folder)
    ? blocked
      ? "error.read_only"
      : null
    : untrustedReason(folder);
  const autoState: CommandState = { enabled: autoReason === null, reason: autoReason };
  const autoReasonId = `${ids}-auto-reason`;
  const autoTitleId = `${ids}-auto-title`;
  const autoDescId = `${ids}-auto-desc`;
  const picking = accountPicking(store, snapshot);
  const accountTarget = `workspace:${id}`;
  const canRemove = protectionOf(folder) !== "chosen";

  useLayoutEffect(() => {
    if (!focusTrust) return;
    const section = trustRef.current;
    if (!folder.root_available || folder.policy === "protected") {
      // A gone or protected project has no trust button: its Remove from list is what the request is for.
      removeRef.current?.focus();
      onFocusDone?.();
      return;
    }
    if (folder.policy === "ordinary" || section === null) {
      onFocusDone?.();
      return;
    }
    const label = t("workspaces.code.trust");
    function focusTrustButton(): boolean {
      const button = [...(section?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
        (candidate) => candidate.textContent === label,
      );
      if (button === undefined) return false;
      button.focus();
      return true;
    }
    if (focusTrustButton()) {
      onFocusDone?.();
      return;
    }
    // The panel loads its inspection first; focus lands when its button appears.
    const observer = new MutationObserver(() => {
      if (focusTrustButton()) {
        observer.disconnect();
        onFocusDone?.();
      }
    });
    observer.observe(section, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [focusTrust, folder.policy, folder.root_available, onFocusDone]);

  async function writeShares(next: readonly string[]): Promise<void> {
    setWriting(true);
    setShareError(null);
    try {
      await store.patch({ [SHARE_KEY]: JSON.stringify(next) });
    } catch (error) {
      setShareError(error instanceof ShellApiError ? error : new ShellApiError(0, "unavailable"));
    } finally {
      setWriting(false);
    }
  }

  /** Drops stored values as they are now, not as this page last drew them: the user may have
   * changed another project since, and this page may be closed. A change that got in first is
   * read and the drop is tried on it. `drop` answers null when nothing drops, and then nothing is
   * written. */
  async function dropStored(
    setError: (error: ShellApiError | null) => void,
    drop: (now: Readonly<Record<string, unknown>>) => Record<string, string> | null,
  ): Promise<void> {
    for (let left = DROP_TRIES; left > 0; left--) {
      const changes = drop(store.getSnapshot().settings?.effective ?? {});
      if (changes === null) return;
      setWriting(true);
      setError(null);
      try {
        await store.patch(changes);
        return;
      } catch (error) {
        const failure =
          error instanceof ShellApiError ? error : new ShellApiError(0, "unavailable");
        if (failure.code === "stale_revision" && failure.current && left > 1)
          store.adoptSettings(failure.current);
        else {
          setError(failure);
          return;
        }
      } finally {
        setWriting(false);
      }
    }
  }

  /** Keeps the shared ids that are still trusted projects in `kept`. */
  const pruneShares = (kept: readonly WorkspaceJson[]): Promise<void> =>
    dropStored(setShareError, (now) => {
      const ids = sharedIds(now[SHARE_KEY]);
      const next = pruned(ids, kept);
      return next.length === ids.length ? null : { [SHARE_KEY]: JSON.stringify(next) };
    });
  /** Only this project's id: `rows` may lack one that was added and shared in another window. */
  const dropShare = (): Promise<void> =>
    dropStored(setShareError, (now) => {
      const ids = sharedIds(now[SHARE_KEY]);
      if (!ids.includes(id)) return null;
      return { [SHARE_KEY]: JSON.stringify(ids.filter((other) => other !== id)) };
    });
  const dropAuto = (): Promise<void> =>
    dropStored(setAutoError, (now) => {
      const ids = sharedIds(now[AUTO_KEY]);
      const policies = proofPolicies(now[PROOF_COMMANDS]);
      const cleared = policies?.delete(id) === true;
      if (!ids.includes(id) && !cleared) return null;
      return {
        [AUTO_KEY]: JSON.stringify(ids.filter((other) => other !== id)),
        ...(cleared && policies
          ? { [PROOF_COMMANDS]: JSON.stringify(Object.fromEntries(policies)) }
          : {}),
      };
    });

  function toggleShare(): void {
    if (!shareState.enabled) return;
    void writeShares(withShare(pruned(stored, rows), id, !checked, rows));
  }

  async function writeAuto(next: readonly string[]): Promise<void> {
    setWriting(true);
    setAutoError(null);
    try {
      const policies = proofPolicies(proof);
      const clear = !next.includes(id) && policies?.delete(id);
      await store.patch({
        [AUTO_KEY]: JSON.stringify(next),
        ...(clear && policies
          ? { [PROOF_COMMANDS]: JSON.stringify(Object.fromEntries(policies)) }
          : {}),
      });
    } catch (error) {
      setAutoError(error instanceof ShellApiError ? error : new ShellApiError(0, "unavailable"));
    } finally {
      setWriting(false);
    }
  }

  function toggleAuto(): void {
    if (!autoState.enabled) return;
    const rest = autoStored.filter((other) => other !== id);
    void writeAuto((autoChecked ? rest : [...rest, id]).sort());
  }

  function handlePolicyChanged(): void {
    void store.refreshWorkspaces().then(() => {
      const kept = store.getSnapshot().workspaces?.workspaces ?? [];
      void pruneShares(kept).then(() => {
        // A project that is no longer trusted must not keep its auto id, or trusting it again
        // would turn auto back on unseen.
        const row = kept.find((candidate) => candidate.workspace_id === id);
        if (row === undefined || !shareable(row)) return dropAuto();
      });
    });
  }

  async function confirmRemove(): Promise<void> {
    setRemoveBusy(true);
    setRemoveError(null);
    try {
      if (api === null) throw new ShellApiError(0, "unavailable");
      try {
        await api.removeWorkspace(crypto.randomUUID(), id);
      } catch (error) {
        if (!(error instanceof ShellApiError && error.status === 404)) throw error;
      }
      await dropShare();
      await dropAuto();
      await store.afterMutation(["capabilities", "workspaces"]);
      setRemoving(false);
      onRemoved?.();
    } catch (error) {
      setRemoveError(
        errorText(error instanceof ShellApiError ? error : new ShellApiError(0, "unavailable")),
      );
    } finally {
      setRemoveBusy(false);
    }
  }

  return (
    <div className="settings-page">
      <section className="settings-card" ref={trustRef}>
        <div className="settings-card-head">
          <h3>{t("projects.settings.trust")}</h3>
          <span className="chip dim">{stateChip(folder)}</span>
        </div>
        <p className="settings-note">{stateLine(folder)}</p>
        {folder.root_available ? (
          <PolicyPanel
            workspaceId={id}
            api={api}
            workspaces={rows}
            onChanged={handlePolicyChanged}
          />
        ) : null}
      </section>

      <section className="settings-card">
        <div className="settings-card-head">
          <h3 id={titleId}>{t("projects.settings.share")}</h3>
          <input
            type="checkbox"
            role="switch"
            className="settings-switch"
            checked={checked}
            aria-checked={checked}
            aria-disabled={!shareState.enabled}
            aria-labelledby={titleId}
            aria-describedby={[descId, describedBy(reasonId, shareState)].filter(Boolean).join(" ")}
            title={reasonTitle(shareState)}
            onChange={toggleShare}
          />
        </div>
        <ReasonHint id={reasonId} state={shareState} />
        <p className="settings-row-desc" id={descId}>
          {t("projects.settings.share_desc")}
        </p>
        <p className="settings-row-desc">
          {tf("projects.settings.share_count", { n: sharedCount, max: MAX_SHARED })}
        </p>
        {shareError !== null ? (
          <p className="settings-error" role="alert">
            {errorText(shareError)}
          </p>
        ) : null}
      </section>

      <section className="settings-card">
        <div className="settings-card-head">
          <h3 id={autoTitleId}>{t("projects.settings.auto")}</h3>
          <input
            type="checkbox"
            role="switch"
            className="settings-switch"
            checked={autoChecked}
            aria-checked={autoChecked}
            aria-disabled={!autoState.enabled}
            aria-labelledby={autoTitleId}
            aria-describedby={[autoDescId, describedBy(autoReasonId, autoState)]
              .filter(Boolean)
              .join(" ")}
            title={reasonTitle(autoState)}
            onChange={toggleAuto}
          />
        </div>
        <ReasonHint id={autoReasonId} state={autoState} />
        <p className="settings-row-desc" id={autoDescId}>
          {t("projects.settings.auto_desc")}
        </p>
        {autoError !== null ? (
          <p className="settings-error" role="alert">
            {errorText(autoError)}
          </p>
        ) : null}
      </section>

      {typeof proof === "string" ? (
        <ProofCommand
          key={JSON.stringify([id, proof])}
          project={id}
          raw={proof}
          store={store}
          disabled={!autoState.enabled}
        />
      ) : null}
      {picking !== null && offersPick(picking, accountTarget) ? (
        <section className="settings-card">
          <div className="settings-card-head">
            <h3>{t("projects.settings.account")}</h3>
          </div>
          <ClaudeAccountPicks
            picking={picking}
            rows={[{ target: accountTarget, label: t("projects.settings.account") }]}
            hint={t("projects.settings.account_hint")}
          />
        </section>
      ) : null}

      <div className="settings-actions">
        {canRemove ? (
          <button
            ref={removeRef}
            type="button"
            className="btn alt sm"
            onClick={() => setRemoving(true)}
          >
            {t("projects.action.remove_from_list")}
          </button>
        ) : null}
      </div>
      {removing ? (
        <ConfirmDialog
          label={tf("projects.settings.remove_label", { name: folder.name })}
          body={tf("projects.settings.remove_confirm", { name: folder.name })}
          confirmLabel={t("projects.remove.confirm_label")}
          destructive
          busy={removeBusy}
          error={removeError}
          onConfirm={() => void confirmRemove()}
          onCancel={() => {
            setRemoving(false);
            setRemoveError(null);
          }}
        />
      ) : null}
    </div>
  );
}
