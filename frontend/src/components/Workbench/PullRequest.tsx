import { useEffect, useRef, useState } from "react";
import {
  type PullCheckJson,
  type PullCommentsJson,
  type PullJson,
  type PullStatusJson,
  type PullsApi,
  PullsApiError,
} from "../../clients/code/pullsApi";
import { t, tf } from "../../i18n/t";
import { draftFits, trimTrailingNewlines } from "../../state/editors";
import { FAILED, PENDING } from "../../state/pullFacts";
import { Icon, type IconName } from "../Icon/Icon";
import { GH_INSTALL_URL, issueRefusal } from "./Issues";
import { rootRefusal } from "./rootRefusal";

export type PullChatTarget = { session_id: string } | { workspace_id: string; worktree_id: string };

export interface ReviewPulls {
  api: PullsApi;
  /** The chats whose root is this worktree, with the titles the window shows for them. */
  chatsIn(worktreeId: string): readonly { session_id: string; title: string }[];
  /** Puts `text` in the target chat's message box, unsent, and opens that chat. Answers null once
   * it is there, else a code: `too_long`, `draft_busy` or a roots refusal. */
  onSendToChat(target: PullChatTarget, text: string): Promise<string | null>;
}

// The mark beside a check's result, so the result does not rest on its colour alone.
const MARKS = {
  passed: "check",
  failed: "close",
  pending: "statusTodo",
  neutral: "dash",
} as const satisfies Record<string, IconName>;

const failed = (check: PullCheckJson) => check.conclusion !== null && FAILED.has(check.conclusion);

/** The pull route's refusals in words; the Issues tab's words where they fit. */
export function pullRefusal(code: string): string {
  if (code === "gh_failed") return t("pulls.refusal.gh_failed");
  if (code === "overloaded") return t("pulls.refusal.overloaded");
  if (code === "invalid_query" || code === "unavailable") return t("pulls.refusal.unavailable");
  return issueRefusal(code);
}

/** Why Send to chat could not put the text in a chat. */
export function sendRefusal(code: string): string {
  if (code === "too_long") return t("pulls.too_long");
  if (code === "draft_busy") return t("pulls.draft_busy");
  return rootRefusal(code);
}

export function checkWords(check: PullCheckJson): string {
  if (check.conclusion !== null) return t(`pulls.check.${check.conclusion}`);
  if (check.status === "IN_PROGRESS") return t("pulls.check.running");
  if (check.status !== null && check.status !== "COMPLETED") return t("pulls.check.waiting");
  return t("pulls.check.unknown");
}

function checkTone(check: PullCheckJson): keyof typeof MARKS {
  if (failed(check)) return "failed";
  if (check.conclusion === "SUCCESS") return "passed";
  if (
    check.conclusion === null
      ? check.status !== null && check.status !== "COMPLETED"
      : PENDING.has(check.conclusion)
  )
    return "pending";
  return "neutral";
}

const quote = (body: string) =>
  trimTrailingNewlines(body)
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

/** What Send to chat puts in a chat's message box: the pull request's number, title and link, then
 * its review comments quoted as text from GitHub, and the failed checks with their links; null when
 * there is neither a comment nor a failed check. It ends with a blank line, so what the user types
 * next starts below the quote rather than inside it. */
export function pullDraft(pull: PullJson, read: PullCommentsJson): string | null {
  const who = (author: string | null) => author ?? t("pulls.draft.someone");
  const said = (body: string) => body.trim() !== "";
  const items: string[] = [];
  for (const review of read.reviews.filter((row) => said(row.body))) {
    const head =
      review.state === null
        ? tf("pulls.draft.review_plain", { author: who(review.author) })
        : tf("pulls.draft.review", {
            author: who(review.author),
            state: t(`pulls.draft.state.${review.state}`),
          });
    items.push(`${head}\n${quote(review.body)}`);
  }
  for (const comment of read.line_comments.filter((row) => said(row.body))) {
    const author = who(comment.author);
    const head =
      comment.line === null
        ? tf("pulls.draft.file", { path: comment.path, author })
        : tf("pulls.draft.line", { path: comment.path, line: comment.line, author });
    items.push(`${head}\n${quote(comment.body)}`);
  }
  for (const comment of read.comments.filter((row) => said(row.body))) {
    items.push(
      `${tf("pulls.draft.comment", { author: who(comment.author) })}\n${quote(comment.body)}`,
    );
  }
  const failing = pull.checks.filter(failed);
  if (items.length === 0 && failing.length === 0) return null;
  if (failing.length > 0) {
    const lines = failing.map((check) =>
      check.link === null ? `- ${check.name}` : `- ${check.name}: ${check.link}`,
    );
    items.push([t("pulls.draft.failed"), ...lines].join("\n"));
  }
  if (read.cut) items.push(t("pulls.draft.cut"));
  const head = [
    tf("pulls.draft.heading", { number: pull.number, title: pull.title }),
    pull.url,
    "",
    t("pulls.draft.intro"),
  ].join("\n");
  return `${[head, ...items].join("\n\n")}\n\n`;
}

/** What Send failures to chat puts in a chat's message box: `pullDraft` with no comments, so the
 * pull request's heading and its failed checks; null when no check failed. The failed set is the
 * one `state/pullFacts.ts` keeps for the stage and the button (a test pins that they agree). */
export function failuresDraft(pull: PullJson): string | null {
  return pullDraft(pull, { reviews: [], line_comments: [], comments: [], cut: false });
}

type Reading =
  | { status: "loading" }
  | { status: "failed"; code: string }
  | { status: "ready"; answer: PullStatusJson };

type Sending =
  | { phase: "idle" }
  | { phase: "reading" }
  | { phase: "choosing"; chats: readonly { session_id: string; title: string }[]; text: string }
  | { phase: "placing" };

const codeOf = (error: unknown) => (error instanceof PullsApiError ? error.code : "unavailable");

/** The worktree branch's GitHub pull request, in Review's push panel or on the worktree's page: read through the user's own
 * `gh` while it shows and each time Review answers again (its Refresh, a commit, a push), never
 * on a timer. Send to chat reads its review comments and puts them in the worktree's chat. */
export function PullRequest({
  pulls,
  workspaceId,
  worktreeId,
  shown,
  reloadKey,
  onOpenUrl,
}: {
  pulls: ReviewPulls;
  workspaceId: string;
  worktreeId: string;
  /** False while Review is hidden: no read, and one read when it shows again. */
  shown: boolean;
  /** A new value reads again: Review answered again. */
  reloadKey: number;
  onOpenUrl(url: string): void;
}) {
  const [reading, setReading] = useState<Reading>({ status: "loading" });
  /** A read is on its way; what the last one said stays on screen until it answers. */
  const [fetching, setFetching] = useState(true);
  const [sending, setSending] = useState<Sending>({ phase: "idle" });
  const [note, setNote] = useState<{ text: string; refusal: boolean } | null>(null);
  const sendCall = useRef<AbortController | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new reloadKey asks again.
  useEffect(() => {
    if (!shown) return;
    const controller = new AbortController();
    const answered = (next: Reading) => {
      if (controller.signal.aborted) return;
      setReading(next);
      setFetching(false);
    };
    setFetching(true);
    pulls.api.status(workspaceId, worktreeId, controller.signal).then(
      (answer) => answered({ status: "ready", answer }),
      (error) => answered({ status: "failed", code: codeOf(error) }),
    );
    return () => controller.abort();
  }, [pulls.api, workspaceId, worktreeId, shown, reloadKey]);

  useEffect(() => () => sendCall.current?.abort(), []);

  async function place(target: PullChatTarget, text: string, controller: AbortController) {
    setSending({ phase: "placing" });
    let code: string | null;
    try {
      code = await pulls.onSendToChat(target, text);
    } catch {
      code = "unavailable";
    }
    if (controller.signal.aborted) return;
    setSending({ phase: "idle" });
    setNote(
      code === null
        ? { text: t("pulls.sent"), refusal: false }
        : { text: sendRefusal(code), refusal: true },
    );
  }

  async function send() {
    if (sending.phase !== "idle" || sendCall.current) return;
    const controller = new AbortController();
    sendCall.current = controller;
    setSending({ phase: "reading" });
    setNote(null);
    try {
      let read: PullStatusJson & PullCommentsJson;
      try {
        read = await pulls.api.comments(workspaceId, worktreeId, controller.signal);
      } catch (error) {
        if (controller.signal.aborted) return;
        setSending({ phase: "idle" });
        setNote({ text: pullRefusal(codeOf(error)), refusal: true });
        return;
      }
      if (controller.signal.aborted) return;
      setReading({ status: "ready", answer: read });
      const text = read.pull === null ? null : pullDraft(read.pull, read);
      if (text === null) {
        setSending({ phase: "idle" });
        if (read.pull !== null) setNote({ text: t("pulls.nothing"), refusal: false });
        return;
      }
      if (!draftFits(text)) {
        setSending({ phase: "idle" });
        setNote({ text: t("pulls.too_long"), refusal: true });
        return;
      }
      const chats = pulls.chatsIn(worktreeId);
      const only = chats.length === 1 ? chats[0] : undefined;
      if (chats.length > 1) {
        setSending({ phase: "choosing", chats, text });
        return;
      }
      await place(
        only
          ? { session_id: only.session_id }
          : { workspace_id: workspaceId, worktree_id: worktreeId },
        text,
        controller,
      );
    } finally {
      if (sendCall.current === controller) sendCall.current = null;
    }
  }

  async function choose(sessionId: string, text: string) {
    if (sending.phase !== "choosing" || sendCall.current) return;
    const controller = new AbortController();
    sendCall.current = controller;
    try {
      await place({ session_id: sessionId }, text, controller);
    } finally {
      if (sendCall.current === controller) sendCall.current = null;
    }
  }

  const pull = reading.status === "ready" ? reading.answer.pull : null;
  return (
    <section className="review-pull" aria-label={t("pulls.heading")}>
      <h3>{t("pulls.heading")}</h3>
      {fetching && <p className="review-reason">{t("issues.loading")}</p>}
      {reading.status === "failed" && (
        <>
          <p role="alert" className="review-refusal">
            {pullRefusal(reading.code)}
          </p>
          {reading.code === "gh_missing" && (
            <button type="button" className="btn txt sm" onClick={() => onOpenUrl(GH_INSTALL_URL)}>
              {t("issues.install")}
            </button>
          )}
        </>
      )}
      {reading.status === "ready" && pull === null && (
        <p className="review-reason">{t("pulls.none")}</p>
      )}
      {reading.status === "ready" && pull !== null && (
        <>
          <button
            type="button"
            className="review-pull-link"
            title={tf("pulls.open_on_github", { number: pull.number })}
            onClick={() => onOpenUrl(pull.url)}
          >
            {tf("issues.number", { number: pull.number })} {pull.title}
          </button>
          <ul className="review-pull-facts">
            <li className="chip">{t(`pulls.state.${pull.state}`)}</li>
            {pull.is_draft && <li className="chip">{t("pulls.is_draft")}</li>}
            {pull.review_decision !== null && (
              <li className="chip">{t(`pulls.decision.${pull.review_decision}`)}</li>
            )}
          </ul>
          {!reading.answer.head_matches && (
            <p className="review-reason">{t("pulls.head_differs")}</p>
          )}
          {reading.answer.others.length > 0 && (
            <p className="review-reason">
              {tf("pulls.others", {
                numbers: reading.answer.others
                  .map((number) => tf("issues.number", { number }))
                  .join(", "),
              })}
            </p>
          )}
          <h4>{t("pulls.checks")}</h4>
          {pull.checks.length === 0 ? (
            <p className="review-reason">{t("pulls.no_checks")}</p>
          ) : (
            <ul className="review-pull-checks">
              {pull.checks.map((check, index) => {
                const tone = checkTone(check);
                return (
                  // Two checks can share a name (a re-run, a matrix), so the index keeps rows apart.
                  // biome-ignore lint/suspicious/noArrayIndexKey: the list is replaced, never reordered.
                  <li key={index} className={`review-pull-check is-${tone}`}>
                    <span className="review-pull-mark" aria-hidden="true">
                      <Icon name={MARKS[tone]} size={12} />
                    </span>
                    <span className="review-pull-check-name">{check.name}</span>
                    <span className="review-pull-result">{checkWords(check)}</span>
                    {check.link !== null && (
                      <button
                        type="button"
                        className="btn txt sm"
                        aria-label={tf("pulls.check.details_of", { name: check.name })}
                        onClick={() => onOpenUrl(check.link as string)}
                      >
                        {t("pulls.check.details")}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {sending.phase === "choosing" ? (
            <fieldset className="review-pull-choose">
              <legend className="review-reason">{t("pulls.choose")}</legend>
              <ul className="review-panel-list">
                {sending.chats.map((chat) => (
                  <li key={chat.session_id}>
                    <button
                      type="button"
                      className="btn alt sm"
                      onClick={() => void choose(chat.session_id, sending.text)}
                    >
                      {chat.title}
                    </button>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className="btn txt sm"
                onClick={() => setSending({ phase: "idle" })}
              >
                {t("pulls.cancel")}
              </button>
            </fieldset>
          ) : (
            <button
              type="button"
              className="btn alt sm"
              disabled={sending.phase !== "idle"}
              title={sending.phase === "placing" ? t("pulls.placing") : undefined}
              onClick={() => void send()}
            >
              {sending.phase === "reading" ? t("pulls.sending") : t("pulls.send")}
            </button>
          )}
        </>
      )}
      <p role="status" aria-live="polite" className="review-reason">
        {note !== null && !note.refusal ? note.text : ""}
      </p>
      {note?.refusal && (
        <p role="alert" className="review-refusal">
          {note.text}
        </p>
      )}
    </section>
  );
}
