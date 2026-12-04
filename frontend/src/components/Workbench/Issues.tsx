import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import {
  type IssueDetailJson,
  type IssueJson,
  type IssuesApi,
  IssuesApiError,
} from "../../clients/code/issuesApi";
import type { Key } from "../../i18n/index";
import { t, tf } from "../../i18n/t";
import { draftFits, trimTrailingNewlines } from "../../state/editors";
import { useRoots } from "../../state/sessionRoots";
import { reviewRefusal } from "./ReviewPanels";
import { rootRefusal } from "./rootRefusal";
import "./Issues.css";

/** GitHub CLI's own install page, offered when `gh` is not found. */
export const GH_INSTALL_URL = "https://cli.github.com/";
// The issues route's own codes; any other (trust, worktree admission) is worded as Review words it.
const REFUSAL_KEYS: Record<string, Key> = {
  not_github: "issues.refusal.not_github",
  gh_missing: "issues.refusal.gh_missing",
  gh_signed_out: "issues.refusal.gh_signed_out",
  gh_failed: "issues.refusal.gh_failed",
  gh_timeout: "issues.refusal.gh_timeout",
  gh_invalid_output: "issues.refusal.gh_invalid_output",
  overloaded: "issues.refusal.overloaded",
  invalid_query: "issues.refusal.invalid_query",
  unknown_worktree: "issues.refusal.unknown_worktree",
  unavailable: "issues.refusal.unavailable",
};

/** The words for a refusal of the issues route. Own keys only, so "toString" is not a row. */
export function issueRefusal(code: string): string {
  const key = Object.hasOwn(REFUSAL_KEYS, code) ? REFUSAL_KEYS[code] : undefined;
  return key ? t(key) : reviewRefusal(code);
}

/** What New worktree from issue puts in the new chat's message box: the issue's number, title and
 * link, then its text from GitHub as a quote, so it reads as someone else's words. It ends with a
 * blank line, so what the user types next starts below the quote rather than inside it. */
export function issueDraft(issue: IssueDetailJson): string {
  const quoted = trimTrailingNewlines(issue.body)
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  const lines = [
    tf("issues.draft.heading", { number: issue.number, title: issue.title }),
    issue.url,
    "",
    t("issues.draft.intro"),
    "",
    quoted,
  ];
  if (issue.body_truncated) lines.push("", t("issues.draft.cut"));
  return `${lines.join("\n")}\n\n`;
}

type Listing =
  | { status: "loading" }
  | { status: "failed"; code: string }
  | { status: "ready"; issues: IssueJson[] };

const codeOf = (error: unknown) => (error instanceof IssuesApiError ? error.code : "unavailable");

/** The Issues tab: a project's (or one of its ready worktrees') open GitHub issues, read through
 * the user's own `gh` when the tab mounts, on a search and on Refresh, and New worktree from issue
 * on one. */
export function Issues({
  api,
  folder,
  onOpenUrl,
  onStartSession,
}: {
  api: IssuesApi;
  folder: WorkspaceJson;
  onOpenUrl(url: string): void;
  /** Starts work on issue `number` from that checkout with `draft` as its unsent first message;
   * answers null once it has started, else the refusal's code. Without it there is no New
   * worktree from issue. */
  onStartSession?(
    root: { workspace_id: string; worktree_id: string | null },
    draft: string,
    number: number,
  ): Promise<string | null>;
}) {
  const ids = useId();
  const trusted = folder.policy === "ordinary";
  const ready = useRoots().worktrees.filter(
    (row) => row.workspace_id === folder.workspace_id && row.state === "ready",
  );
  const [chosen, setChosen] = useState<string | null>(null);
  // A worktree that is gone or not ready falls back to the folder itself.
  const worktreeId = ready.find((row) => row.worktree_id === chosen)?.worktree_id ?? null;
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  const [listing, setListing] = useState<Listing>({ status: "loading" });
  const [opening, setOpening] = useState<number | null>(null);
  const [openRefusal, setOpenRefusal] = useState<{ number: number; text: string } | null>(null);
  const openCall = useRef<AbortController | null>(null);

  // One read per checkout, search and Refresh; nothing runs `gh` before the tab mounts this.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `reads` asks for the same read again.
  useEffect(() => {
    if (!trusted) return;
    const controller = new AbortController();
    setListing({ status: "loading" });
    setOpenRefusal(null);
    api.list(folder.workspace_id, worktreeId, search, controller.signal).then(
      (issues) => {
        if (!controller.signal.aborted) setListing({ status: "ready", issues });
      },
      (error) => {
        if (!controller.signal.aborted) setListing({ status: "failed", code: codeOf(error) });
      },
    );
    return () => controller.abort();
  }, [api, folder.workspace_id, worktreeId, search, trusted, reads]);

  useEffect(() => () => openCall.current?.abort(), []);

  function submit(event: FormEvent) {
    event.preventDefault();
    const next = typed.trim() || null;
    if (next === search) setReads((n) => n + 1);
    else setSearch(next);
  }

  async function openChat(issue: IssueJson) {
    if (!onStartSession || openCall.current) return;
    const controller = new AbortController();
    openCall.current = controller;
    setOpening(issue.number);
    setOpenRefusal(null);
    const refuse = (text: string) => {
      if (!controller.signal.aborted) setOpenRefusal({ number: issue.number, text });
    };
    try {
      let shown: IssueDetailJson;
      try {
        shown = await api.view(folder.workspace_id, worktreeId, issue.number, controller.signal);
      } catch (error) {
        refuse(issueRefusal(codeOf(error)));
        return;
      }
      if (controller.signal.aborted) return;
      const draft = issueDraft(shown);
      if (!draftFits(draft)) {
        refuse(t("issues.too_long"));
        return;
      }
      const code = await onStartSession(
        { workspace_id: folder.workspace_id, worktree_id: worktreeId },
        draft,
        issue.number,
      );
      if (code !== null) refuse(rootRefusal(code));
    } catch {
      refuse(rootRefusal("unavailable"));
    } finally {
      if (openCall.current === controller) openCall.current = null;
      if (!controller.signal.aborted) setOpening(null);
    }
  }

  if (!trusted) return <p className="issues-reason">{rootRefusal("trust_required")}</p>;

  return (
    <div className="issues">
      <div className="issues-bar">
        <label>
          {t("issues.checkout")}
          <select
            value={worktreeId ?? ""}
            onChange={(event) => setChosen(event.target.value || null)}
          >
            <option value="">{t("issues.this_folder")}</option>
            {ready.map((row) => (
              <option key={row.worktree_id} value={row.worktree_id}>
                {tf("issues.worktree", { branch: row.branch })}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="btn txt sm" onClick={() => setReads((n) => n + 1)}>
          {t("issues.refresh")}
        </button>
      </div>
      <form className="issues-search" onSubmit={submit}>
        <label htmlFor={`${ids}-search`} className="sr-only">
          {t("issues.search")}
        </label>
        <input
          id={`${ids}-search`}
          type="search"
          maxLength={256}
          value={typed}
          placeholder={t("issues.search")}
          onChange={(event) => setTyped(event.target.value)}
        />
        <button type="submit" className="btn alt sm">
          {t("issues.search_button")}
        </button>
      </form>
      {listing.status === "loading" && <p className="issues-reason">{t("issues.loading")}</p>}
      {listing.status === "failed" && (
        <div className="issues-refusal">
          <p role="alert">{issueRefusal(listing.code)}</p>
          {listing.code === "gh_missing" && (
            <button type="button" className="btn txt sm" onClick={() => onOpenUrl(GH_INSTALL_URL)}>
              {t("issues.install")}
            </button>
          )}
        </div>
      )}
      {listing.status === "ready" &&
        (listing.issues.length === 0 ? (
          <p className="issues-reason">
            {search === null ? t("issues.none") : t("issues.none_found")}
          </p>
        ) : (
          <ul className="issues-list">
            {listing.issues.map((issue) => (
              <li key={issue.number} className="issues-item">
                <div className="issues-head">
                  <span className="issues-number">
                    {tf("issues.number", { number: issue.number })}
                  </span>
                  <span className="issues-title">{issue.title}</span>
                </div>
                {issue.labels.length > 0 && (
                  <ul className="issues-labels" aria-label={t("issues.labels")}>
                    {issue.labels.map((label) => (
                      <li key={label} className="chip">
                        {label}
                      </li>
                    ))}
                  </ul>
                )}
                <div className="issues-meta">
                  {issue.author !== null && (
                    <span>{tf("issues.by", { author: issue.author })}</span>
                  )}
                  {issue.updated_at !== null && (
                    <time dateTime={issue.updated_at}>
                      {tf("issues.updated", {
                        date: new Date(issue.updated_at).toLocaleString(),
                      })}
                    </time>
                  )}
                  {onStartSession && (
                    <button
                      type="button"
                      className="btn alt sm"
                      aria-label={tf("issues.new_worktree_on", { number: issue.number })}
                      disabled={opening !== null}
                      onClick={() => void openChat(issue)}
                    >
                      {opening === issue.number ? t("issues.opening") : t("issues.new_worktree")}
                    </button>
                  )}
                </div>
                {openRefusal?.number === issue.number && (
                  <p role="alert" className="issues-refusal">
                    {openRefusal.text}
                  </p>
                )}
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}
