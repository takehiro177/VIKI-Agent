/**
 * Shared mechanics between CreateVaultForm and OpenVaultForm:
 * - the select-after-success POST every successful create/open must make — the backend
 *   registers a workspace without selecting it, so without this the chat keeps
 *   saying no knowledge base is attached — followed by a capabilities+workspaces refresh
 *   regardless of whether the select itself lands;
 * - the per-field error text a create/open refusal renders on the field it concerns;
 * - Escape as a second way to press Back.
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { type ShellApi, ShellApiError } from "../../clients/app/shellApi";
import type { Key } from "../../i18n/index";
import { errorText, t } from "../../i18n/t";
import { type PlatformKind, platformKind } from "../../platform";
import type { ShellStore } from "../../state/shell";

/** `mount_point` reads a different sentence per OS: Windows has its own drive-letter text,
 * macOS and Linux (no drive letters) share one POSIX sentence. */
const MOUNT_POINT_KEY: Readonly<Record<PlatformKind, Key>> = {
  windows: "field.unsupported_location.mount_point",
  mac: "field.unsupported_location.mount_point_posix",
  linux: "field.unsupported_location.mount_point_posix",
};

export const VaultSwitchBlocked = createContext(false);

export type SelectOutcome =
  | { kind: "pending" }
  | { kind: "done"; restartRequired: boolean }
  | { kind: "failed"; error: ShellApiError }
  /** A 409 `acknowledgement_required` whose `extra.required` is a string array: the select did
   * not happen, and `required` names the items a `UseAcknowledgement` checklist must render
   * before `run` is called again. `acknowledged` is the list the failing call itself sent
   * (`[]` when it sent none) — the server re-inspects on every select and its 409 names only the
   * items still missing from what was sent, so a retry must carry `acknowledged` union `required`
   * (`unionAcknowledgements` below), never `required` alone: a folder gaining a new marker
   * between one 409 and the next must not drop an item already ticked. */
  | { kind: "needs_ack"; workspaceId: string; required: string[]; acknowledged: string[] };

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** `acknowledged` followed by `required`, deduplicated, each item kept at its first-seen
 * position: the list a retry after a `needs_ack` outcome must send. The server's 409 names only
 * the items still missing from what the failing call sent, so dropping `acknowledged` on a retry
 * (sending only the newest `required`) can alternate forever between two items that each 409
 * reports the other as missing. */
export function unionAcknowledgements(
  acknowledged: readonly string[],
  required: readonly string[],
): string[] {
  const seen = new Set<string>();
  const union: string[] = [];
  for (const item of [...acknowledged, ...required]) {
    if (seen.has(item)) continue;
    seen.add(item);
    union.push(item);
  }
  return union;
}

/** Runs after a successful createVault/openVault. The registration already happened by the time
 * this runs, so capabilities and workspaces are refreshed whether the select call lands or not. */
export function useSelectAfterVaultAction(
  api: ShellApi,
  store: ShellStore,
): {
  outcome: SelectOutcome | null;
  run: (workspaceId: string, acknowledged?: string[]) => void;
} {
  // `run` comes after a wait that can last many seconds: it reads the newest unsaved-work state, and
  // switches the vault only while its form is still on the page.
  const blocked = useRef(false);
  blocked.current = useContext(VaultSwitchBlocked);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [outcome, setOutcome] = useState<SelectOutcome | null>(null);

  const run = useCallback(
    (workspaceId: string, acknowledged?: string[]) => {
      if (!mounted.current) {
        void store.afterMutation(["capabilities", "workspaces"]);
        return;
      }
      setOutcome({ kind: "pending" });
      void (async () => {
        try {
          if (blocked.current) throw new ShellApiError(409, "vault_unsaved");
          const result = await api.selectWorkspace(crypto.randomUUID(), workspaceId, acknowledged);
          await store.afterMutation(["capabilities", "workspaces"]);
          setOutcome({ kind: "done", restartRequired: result.restart_required });
        } catch (error) {
          // afterMutation is documented as never rejecting (its own refreshes never throw).
          await store.afterMutation(["capabilities", "workspaces"]);
          if (
            error instanceof ShellApiError &&
            error.code === "acknowledgement_required" &&
            isStringArray(error.extra.required)
          ) {
            setOutcome({
              kind: "needs_ack",
              workspaceId,
              required: error.extra.required,
              acknowledged: acknowledged ?? [],
            });
            return;
          }
          setOutcome({
            kind: "failed",
            error: error instanceof ShellApiError ? error : new ShellApiError(0, "unavailable"),
          });
        }
      })();
    },
    [api, store],
  );

  return { outcome, run };
}

/** Escape goes back as the Back button does, so not while the form waits for its answer: the
 * request would go on with nowhere left to show a refusal. */
export function useEscapeBack(onBack: () => void, waiting: boolean): void {
  useEffect(() => {
    if (waiting) return;
    function onWindowKeyDown(event: KeyboardEvent): void {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== "Escape") return;
      // The app menu can open over a form; Escape then belongs to the menu alone. Checking the
      // live DOM, as useModalFocus.ts does, is right whichever window listener runs first.
      if (document.querySelector('[role="menu"]') !== null) return;
      event.stopImmediatePropagation();
      onBack();
    }
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [onBack, waiting]);
}

/** Whether the client genuinely cannot tell if the write landed: a dropped connection, a client
 * timeout, an unreadable body, a 408, or any 5xx (including a plain-text crash response, which
 * still surfaces as `http_error` at the response's own status). Same shape as state/editors.ts's
 * `ambiguous`, kept separate because it reads a `ShellApiError`, not a `DurableApiError`.
 * `invalid_input` is status 0 too, but it is the client's own refusal of a value the user
 * typed — never ambiguous, always a plain field problem. */
export function ambiguousFailure(error: ShellApiError): boolean {
  return (
    error.code !== "invalid_input" &&
    (error.status === 0 || error.status >= 500 || error.status === 408)
  );
}

/** The text a create/open error shows on the field it concerns: `field.<code>` when the catalog
 * has a field row for the code, else the plain `error.<code>` row. `unsupported_location` reads
 * its cause from `extra.reason` first, falling back to the generic
 * `field.unsupported_location` row for an unknown reason.
 * Reason `mount_point` reads its sentence from `MOUNT_POINT_KEY[platformKind()]` instead of the
 * reason string, since Windows and POSIX need different wording (there are no drive letters off
 * Windows). `denied_location` reads its cause from `extra.denied` the same way, falling back to
 * the generic `field.denied_location` row for a category with no row of its own (e.g. `temp`). */
export function fieldMessage(error: ShellApiError): string {
  if (error.code === "unsupported_location") {
    const reason = error.extra.reason;
    if (typeof reason === "string") {
      const specific =
        reason === "mount_point"
          ? MOUNT_POINT_KEY[platformKind()]
          : (`field.unsupported_location.${reason}` as Key);
      const value = t(specific);
      if (value !== specific) return value;
    }
  }
  if (error.code === "denied_location") {
    const denied = error.extra.denied;
    if (typeof denied === "string") {
      const specific = `field.denied_location.${denied}` as Key;
      const value = t(specific);
      if (value !== specific) return value;
    }
  }
  const key = `field.${error.code}` as Key;
  const value = t(key);
  return value === key ? errorText(error) : value;
}
