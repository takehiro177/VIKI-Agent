import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import {
  type CloneStatus,
  type ProjectClone,
  type ShellApi,
  ShellApiError,
  type WorkspaceJson,
} from "../../clients/app/shellApi";
import type { CommandState } from "../../commands";
import { en, type Key } from "../../i18n";
import { t, tf } from "../../i18n/t";
import { useFolderPicker } from "../Onboarding/FolderPicker";
import { resultRow, successRow } from "./AddFolders";

function message(code: string) {
  const key = `projects.clone.error.${code}` as Key;
  return tf(key in en ? key : "projects.clone.error.other", { sshHost: `git${"@"}github.com` });
}

function running(
  job: ProjectClone | null | undefined,
): job is Extract<ProjectClone, { phase: "downloading" | "writing" | "adding" }> {
  return job?.phase === "downloading" || job?.phase === "writing" || job?.phase === "adding";
}

// Keep observing a started clone when the dialog closes. Only the server owns
// its lifetime and elapsed time, including across a window reload.
export function useProjectClone(
  api: ShellApi | null,
  open: boolean,
  projects: WorkspaceJson[],
  onAdded: () => Promise<void>,
) {
  const [status, setStatus] = useState<CloneStatus | null>(null);
  const [pending, setPending] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const refreshed = useRef<string | null>(null);
  const refresh = useEffectEvent((id: string) => {
    if (!projects.some((project) => project.workspace_id === id)) void onAdded();
  });
  const job = status?.clone;
  const [check, setCheck] = useState(true);
  useEffect(() => {
    if (open) setCheck(true);
    else setErrorCode(null);
  }, [open]);
  useEffect(() => {
    if (job?.phase === "done" && refreshed.current !== job.clone_id) {
      refreshed.current = job.clone_id;
      refresh(job.workspace.workspace_id);
    }
  }, [job]);

  useEffect(() => {
    if (!api || pending || (!check && !running(status?.clone))) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try {
        const next = await api.cloneStatus();
        if (!live) return;
        setReadError(null);
        if (!running(next.clone)) setErrorCode((code) => (code === "too_late" ? null : code));
        setStatus(next);
        setCheck(false);
      } catch (caught) {
        if (!live) return;
        const code = caught instanceof ShellApiError ? caught.code : "unavailable";
        setReadError(
          code === "network_error" || code === "timeout"
            ? t("projects.clone.retry")
            : message(code),
        );
        timer = setTimeout(read, 3000);
      }
    };
    if (check) void read();
    else timer = setTimeout(read, 1000);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, check, pending, status]);

  async function submit(action: (api: ShellApi) => Promise<CloneStatus>) {
    if (!api || pending) return;
    setPending(true);
    setErrorCode(null);
    try {
      setStatus(await action(api));
      setCheck(false);
      setReadError(null);
    } catch (caught) {
      setCheck(true);
      const code = caught instanceof ShellApiError ? caught.code : "unavailable";
      // Cancel waits for cleanup. A window timeout leaves the outcome to the next status read.
      if (!(running(job) && code === "timeout")) setErrorCode(code);
    } finally {
      setPending(false);
    }
  }
  return {
    status,
    pending,
    submit,
    error: readError ?? (errorCode ? message(errorCode) : null),
    readError,
  };
}

function preview(parent: string, repository: string) {
  const name = repository
    .split("/")
    .pop()
    ?.replace(/\.git$/, "");
  if (!parent || !name || !repository.includes("/") || !/^[\w][\w.-]*$/.test(name)) return null;
  return parent.replace(/[\\/]+$/, "") + (parent.includes("\\") ? "\\" : "/") + name;
}

function elapsed(seconds = 0) {
  return [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, "0")).join(":");
}

export function GitHubClone({
  controller,
  state,
  projects,
  onTrust,
}: {
  controller: ReturnType<typeof useProjectClone>;
  state: CommandState;
  projects: WorkspaceJson[] | undefined;
  onTrust: (id: string) => void;
}) {
  const { status, pending, submit, error, readError } = controller;
  const job = status?.clone;
  const workspace =
    job?.phase === "done"
      ? projects === undefined
        ? job.workspace
        : projects.find((p) => p.workspace_id === job.workspace.workspace_id)
      : undefined;
  const picker = useFolderPicker();
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState(false);
  const [repository, setRepository] = useState("");
  const [folder, setFolder] = useState<string | null>(null);
  const parent = folder ?? status?.default_parent ?? "";
  const path = preview(parent.trim(), repository.trim());
  const active = running(job);
  const parentId = useId();
  const reasonId = useId();
  function disabledReason() {
    if (!state.enabled && state.reason) return t(state.reason);
    if (active) return t("projects.clone.busy");
    if (pending) return t("projects.clone.starting");
    if (!status) return t("projects.clone.checking");
    if (!repository.trim()) return t("projects.clone.enter");
    if (!parent.trim()) return t("projects.clone.choose");
    return null;
  }
  const reason = readError ?? disabledReason();

  async function browse() {
    if (!picker) return;
    setPicking(true);
    setPickError(false);
    try {
      const [picked] = await picker.pick(t("projects.clone.parent"), false);
      if (picked) setFolder(picked);
    } catch {
      setPickError(true);
    } finally {
      setPicking(false);
    }
  }

  return (
    <div className="project-clone">
      {job && (
        <div className="project-clone-result">
          <strong>{job.repository}</strong>
          {running(job) ? (
            <>
              <span>{job.destination}</span>
              <div className="project-clone-line">
                <span role="status">{t(`projects.clone.${job.phase}`)}</span>
                <span>{elapsed(job.elapsed_seconds)}</span>
                <button
                  className="btn alt sm"
                  type="button"
                  disabled={pending || job.phase === "adding"}
                  onClick={() => void submit((api) => api.cancelClone(job.clone_id))}
                >
                  {t("projects.clone.cancel")}
                </button>
              </div>
            </>
          ) : job.phase === "done" ? (
            <div role="status">
              <span>{job.destination}</span>
              {workspace && (
                <ul className="ws-add-rows">
                  {resultRow(successRow({ created: job.created, workspace }), 0, onTrust)}
                </ul>
              )}
              {job.notes.includes("submodules") && <p>{t("projects.clone.submodules")}</p>}
              {job.notes.includes("lfs") && <p>{t("projects.clone.lfs")}</p>}
            </div>
          ) : (
            <>
              {job.phase === "failed" ? (
                <span role="alert">{message(job.code)}</span>
              ) : (
                <span role="status">
                  {t(job.kept ? "projects.clone.stopped" : "projects.clone.cancelled")}
                </span>
              )}
              {job.kept && <span>{tf("projects.clone.kept", { path: job.destination })}</span>}
            </>
          )}
        </div>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!reason && !picking)
            void submit((api) =>
              api.startClone(crypto.randomUUID(), repository.trim(), parent.trim()),
            );
        }}
      >
        <label>
          {t("projects.add.heading")}
          <input
            type="text"
            value={repository}
            placeholder={t("projects.clone.repository")}
            maxLength={512}
            spellCheck={false}
            autoComplete="off"
            disabled={pending}
            onChange={(event) => setRepository(event.target.value)}
          />
        </label>
        <label htmlFor={parentId}>{t("projects.clone.parent")}</label>
        <div className="project-clone-line">
          <input
            id={parentId}
            type="text"
            value={parent}
            maxLength={1024}
            spellCheck={false}
            disabled={pending || picking}
            onChange={(event) => setFolder(event.target.value)}
          />
          {picker?.status.available && (
            <button
              type="button"
              className="btn alt sm"
              disabled={pending || picking}
              onClick={() => void browse()}
            >
              {t("onboarding.picker.browse")}
            </button>
          )}
        </div>
        {pickError && <span role="alert">{t("onboarding.picker.reason.unknown")}</span>}
        {path && (
          <div>
            {t("projects.clone.folder")} <span className="mono">{path}</span>
          </div>
        )}
        {error && <span role="alert">{error}</span>}
        <div className="project-clone-line">
          {reason && !readError && <span id={reasonId}>{reason}</span>}
          <button
            className="btn go sm"
            type="submit"
            disabled={!!reason || picking}
            aria-describedby={reason && !readError ? reasonId : undefined}
          >
            {t("projects.clone.start")}
          </button>
        </div>
      </form>
    </div>
  );
}
