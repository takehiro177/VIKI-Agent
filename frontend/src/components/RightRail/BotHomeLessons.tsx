/** The lessons waiting for the owner, in a Bot's Home. Apply and Reject run here only for the three
 * additions Learning itself can undo, and only when Learning would allow them; every other row
 * sends the owner to Learning. The words and the client are Learning's own (`BotLearningCard`). */
import { type ReactElement, useEffect, useId, useRef, useState } from "react";
import {
  type BotLearningApi,
  BotLearningApiError,
  type LearningProposal,
} from "../../clients/messaging/botLearningApi";
import type { Key } from "../../i18n";
import { t, tf } from "../../i18n/t";
import { shortAge } from "../../state/shortAge";
import { Icon } from "../Icon/Icon";
import { shownRows } from "./botHomeGroups";
import "./BotHome.css";
import "./BotHomeLessons.css";

export const LESSONS_FOLD = "home:lessons";

export interface BotHomeLessonsProps {
  botId: string;
  api: BotLearningApi;
  /** Learning's own gate: the Bot's vault active, a profile not archived. */
  canAnswer: boolean;
  /** Facts about the owner require an ordinary vault. */
  allowProfile: boolean;
  /** Reads happen only while the Home is on screen. */
  shown: boolean;
  /** A refresh cue: a new value reads the proposals again. */
  cue: string;
  nowMs: number;
  /** The card or chat title for an evidence session, or null when unknown. */
  sourceOf: (sessionId: string) => string | null;
  open: boolean;
  onFold: (key: string, open: boolean) => void;
  onOpenLearning: () => void;
}

const OP_KEYS: Record<LearningProposal["op"], Key> = {
  lesson_add: "bots.learning.op.lesson_add",
  fact_add: "bots.learning.op.fact_add",
  profile_add: "bots.learning.op.profile_add",
  record_supersede: "bots.learning.op.record_supersede",
  record_retire: "bots.learning.op.record_retire",
};
const ANSWERABLE = new Set<LearningProposal["op"]>(["lesson_add", "fact_add", "profile_add"]);

type Read =
  | { botId: string; proposals: LearningProposal[]; appKept: boolean }
  | { botId: string; failed: true };

function message(error: unknown): string {
  if (error instanceof BotLearningApiError) return error.detail || error.code;
  return "unavailable";
}

function stamp(item: LearningProposal): number {
  const value = Date.parse(item.created_at);
  return Number.isNaN(value) ? 0 : value;
}

function meta(item: LearningProposal, nowMs: number, sourceOf: (id: string) => string | null) {
  const created = Date.parse(item.created_at);
  const age = Number.isNaN(created) ? null : shortAge(nowMs - created);
  let source: string | null = null;
  for (const entry of item.evidence) {
    source = entry.session_id ? sourceOf(entry.session_id) : null;
    if (source) break;
  }
  let when = "";
  if (source && age) when = tf("bots.home.lessons.from", { source, age });
  else if (age) when = tf("bots.home.lessons.age", { age });
  else if (source) when = source;
  const op = item.op === "lesson_add" ? "" : t(OP_KEYS[item.op]);
  return [op, when].filter(Boolean).join(" · ");
}

function Row({
  item,
  text,
  busy,
  canAnswer,
  onDecide,
  onOpenLearning,
}: {
  item: LearningProposal;
  text: string;
  busy: boolean;
  canAnswer: boolean;
  onDecide: (item: LearningProposal, action: "apply" | "reject") => void;
  onOpenLearning: () => void;
}): ReactElement {
  const claimId = useId();
  const inPlace = canAnswer && ANSWERABLE.has(item.op);
  return (
    <div className="bot-home-lesson">
      <div id={claimId} className="bot-home-lesson-claim">
        {item.claim || item.target_claim}
      </div>
      {text ? <div className="bot-home-lesson-meta">{text}</div> : null}
      <div className="bot-home-lesson-actions">
        {inPlace ? (
          <>
            <button
              type="button"
              className="btn go sm"
              aria-describedby={claimId}
              disabled={busy}
              onClick={() => onDecide(item, "apply")}
            >
              {t("bots.learning.apply")}
            </button>
            <button
              type="button"
              className="btn alt sm"
              aria-describedby={claimId}
              disabled={busy}
              onClick={() => onDecide(item, "reject")}
            >
              {t("bots.learning.reject")}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="btn alt sm"
            aria-describedby={claimId}
            onClick={onOpenLearning}
          >
            {t("bots.home.lessons.open")}
          </button>
        )}
      </div>
    </div>
  );
}

export function BotHomeLessons({
  botId,
  api,
  canAnswer,
  allowProfile,
  shown,
  cue,
  nowMs,
  sourceOf,
  open,
  onFold,
  onOpenLearning,
}: BotHomeLessonsProps): ReactElement | null {
  const [read, setRead] = useState<Read | null>(null);
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const bodyId = useId();
  const current = useRef(botId);
  current.current = botId;
  // Set once a decide has finished: the next read to settle frees the buttons, so a decided row
  // cannot be pressed again before the list says it is no longer open.
  const rereading = useRef(false);
  const settled = (): void => {
    if (!rereading.current) return;
    rereading.current = false;
    setBusy(false);
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: cue and tick are explicit read requests
  useEffect(() => {
    if (!shown) return;
    const controller = new AbortController();
    void api.overview(botId, controller.signal).then(
      (value) => {
        if (controller.signal.aborted) return;
        settled();
        if (current.current !== botId || value.bot_id !== botId) return;
        setRead({
          botId,
          proposals: value.proposals.filter((item) => item.state === "open"),
          appKept: value.records_kept === "app",
        });
      },
      () => {
        if (controller.signal.aborted) return;
        settled();
        if (current.current !== botId) return;
        setRead({ botId, failed: true });
      },
    );
    return () => controller.abort();
  }, [api, botId, shown, cue, tick]);

  async function decide(item: LearningProposal, action: "apply" | "reject"): Promise<void> {
    if (busy || !canAnswer) return;
    setBusy(true);
    setError(null);
    try {
      await api.decide(item.proposal_id, action);
    } catch (failure) {
      setError(tf("bots.learning.failed", { message: message(failure) }));
    } finally {
      rereading.current = true;
      setTick((value) => value + 1);
    }
  }

  const ready = read?.botId === botId ? read : null;
  if (!ready) return null;
  const failed = "failed" in ready;
  const proposals = failed ? [] : [...ready.proposals].sort((a, b) => stamp(b) - stamp(a));
  if (!failed && proposals.length === 0) return null;
  const total = proposals.length;
  const count = all ? total : shownRows(total);
  const hidden = total - count;

  return (
    <section className="bot-home-group bot-home-lessons">
      <button
        type="button"
        className="bot-home-group-head lbl"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => onFold(LESSONS_FOLD, !open)}
      >
        <span className="bot-home-group-caret" aria-hidden="true">
          <Icon name="chevron" size={12} />
        </span>
        <span className="bot-home-group-title">{t("bots.home.lessons.title")}</span>
        {failed ? null : <span className="bot-home-group-count">{total}</span>}
      </button>
      {open ? (
        <div id={bodyId} className="bot-home-group-body">
          {failed ? (
            <div className="bot-home-lesson">
              <div className="bot-home-lesson-claim">{t("bots.home.lessons.failed")}</div>
              <div className="bot-home-lesson-actions">
                <button type="button" className="btn alt sm" onClick={onOpenLearning}>
                  {t("bots.home.lessons.open")}
                </button>
              </div>
            </div>
          ) : (
            proposals
              .slice(0, count)
              .map((item) => (
                <Row
                  key={item.proposal_id}
                  item={item}
                  text={meta(item, nowMs, sourceOf)}
                  busy={busy}
                  canAnswer={
                    canAnswer && (item.op !== "profile_add" || (allowProfile && !ready.appKept))
                  }
                  onDecide={(row, action) => void decide(row, action)}
                  onOpenLearning={onOpenLearning}
                />
              ))
          )}
          {error ? (
            <p role="alert" className="bot-home-lesson-error">
              {error}
            </p>
          ) : null}
          {hidden > 0 ? (
            <button type="button" className="bot-home-more" onClick={() => setAll(true)}>
              {tf("bots.home.showMore", { count: hidden })}
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
