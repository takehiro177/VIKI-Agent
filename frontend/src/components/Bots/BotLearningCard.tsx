import { useEffect, useRef, useState } from "react";
import {
  type BotLearningApi,
  BotLearningApiError,
  type LearningOverview,
  type LearningProposal,
  type LearningRun,
  type ProposalAction,
} from "../../clients/messaging/botLearningApi";
import type { BotRow } from "../../clients/messaging/botsApi";
import type { Key } from "../../i18n";
import { formatCount, t, tf, tn } from "../../i18n/t";
import { visibleTimeout } from "../../state/visibility";
import { Loading } from "../Loading/Loading";
import "./BotLearningCard.css";

/** The two settings that start learning runs without a click, and their writer. */
export interface LearningAuto {
  reflect: boolean;
  dream: boolean;
  set(key: "bots.auto_reflect" | "bots.auto_dream", value: boolean): Promise<void>;
}

export interface BotLearningCardProps {
  api: BotLearningApi;
  bot: BotRow;
  disabled: boolean;
  auto?: LearningAuto;
  /** Keep the Bot and team proposal lists in sync after owner decisions. */
  refresh?: number;
  onDecided?(): void;
  /** How often to look again while a run is going, in milliseconds. */
  pollMs?: number;
}

const STATE_KEYS: Record<LearningProposal["state"], Key> = {
  open: "bots.learning.state.open",
  applied: "bots.learning.state.applied",
  rejected: "bots.learning.state.rejected",
  stale: "bots.learning.state.stale",
  undone: "bots.learning.state.undone",
};
/** The words for the reasons a run ends with (`bot_proposals.RUN_REASONS`). */
const REASON_KEYS: Readonly<Record<string, Key>> = {
  no_episodes: "bots.learning.reason.no_episodes",
  not_sent: "bots.learning.reason.not_sent",
  deadline: "bots.learning.reason.deadline",
  cancelled: "bots.learning.reason.cancelled",
  error: "bots.learning.reason.error",
  no_reply: "bots.learning.reason.no_reply",
  over_limit: "bots.learning.reason.over_limit",
  app_closed: "bots.learning.reason.app_closed",
  internal: "bots.learning.reason.internal",
  too_many_sessions: "bots.learning.reason.too_many_sessions",
  cli_missing: "bots.learning.reason.cli_missing",
  not_logged_in: "bots.learning.reason.not_logged_in",
  billing: "bots.learning.reason.billing",
  crashed: "bots.learning.reason.crashed",
};

const MODE_KEYS: Record<LearningRun["mode"], Key> = {
  reflect: "bots.learning.run.reflect",
  dream: "bots.learning.run.dream",
  import: "bots.learning.run.import",
};
/** The most marked chats the server lists (`bot_episodes.MAX_MARKS_SHOWN`). */
const MARKS_SHOWN = 50;
const UNDOABLE = new Set(["lesson_add", "fact_add", "profile_add"]);

/** The words for a failed Learning request: the server's own sentence, or, for a failure that
 * brought none, what to do next. */
export function learningFailure(error: unknown): string {
  return error instanceof BotLearningApiError && error.detail
    ? tf("bots.learning.failed", { message: error.detail })
    : t("bots.learning.noAnswer");
}

export function BotLearningCard({
  api,
  bot,
  disabled,
  auto,
  refresh,
  onDecided,
  pollMs = 3000,
}: BotLearningCardProps) {
  const [overview, setOverview] = useState<LearningOverview | null>(null);
  /** Reads that failed since the last answer. */
  const [failed, setFailed] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const botId = bot.bot_id;
  const current = useRef(botId);
  current.current = botId;
  const name = bot.profile?.identity?.name ?? "Bot";

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt and refresh are explicit reload requests
  useEffect(() => {
    const controller = new AbortController();
    void api.overview(botId, controller.signal).then(
      (value) => {
        if (controller.signal.aborted || current.current !== botId) return;
        setOverview(value);
        setFailed(0);
      },
      () => {
        if (!controller.signal.aborted && current.current === botId)
          setFailed((count) => count + 1);
      },
    );
    return () => controller.abort();
  }, [api, botId, attempt, refresh]);

  const running = overview?.bot_id === botId ? overview.running : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a failed poll waits for the next one too
  useEffect(() => {
    if (overview?.bot_id !== botId) return;
    // A run can end while the overview is read: its row then still waits for the result.
    if (!overview.running && !overview.runs.some((run) => run.state === "running")) return;
    return visibleTimeout(() => setAttempt((value) => value + 1), pollMs);
  }, [overview, failed, botId, pollMs]);

  // A press disables its button, and the read that follows may take it away. The focus goes back to
  // it, else to the card, unless the user has moved on.
  const card = useRef<HTMLElement>(null);
  const pressed = useRef<{ button: HTMLElement; before: LearningOverview | null } | null>(null);
  useEffect(() => {
    if (busy || !pressed.current) return;
    const { button, before } = pressed.current;
    if (document.activeElement === document.body)
      (button.isConnected && !button.matches(":disabled") ? button : card.current)?.focus({
        preventScroll: true,
      });
    if (overview !== before) pressed.current = null;
  }, [busy, overview]);

  async function act(action: () => Promise<unknown>, describe = learningFailure): Promise<void> {
    if (disabled || busy) return;
    const button = document.activeElement;
    pressed.current =
      button instanceof HTMLElement && card.current?.contains(button)
        ? { button, before: overview }
        : null;
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (failure) {
      setError(describe(failure));
    } finally {
      setBusy(false);
      setAttempt((value) => value + 1);
    }
  }

  const retry = (
    <>
      <p role="alert">{t("bots.learning.error")}</p>
      <button type="button" className="btn alt sm" onClick={() => setAttempt((v) => v + 1)}>
        {t("bots.learning.retry")}
      </button>
    </>
  );
  const ready = overview?.bot_id === botId ? overview : null;
  if (!ready) {
    return (
      <section
        id={`bot-learning-${botId}`}
        tabIndex={-1}
        className="bot-learning-card"
        aria-label={t("bots.learning")}
      >
        <h3>{t("bots.learning")}</h3>
        {failed > 0 ? retry : <Loading>{tf("bots.learning.loading", { name })}</Loading>}
      </section>
    );
  }

  const open = ready.proposals.filter((item) => item.state === "open");
  const decided = ready.proposals.filter((item) => item.state !== "open");
  const off = disabled || busy;
  // A run still going has no result yet; the card's "A learning run is going" line says it.
  const finished = ready.runs.filter((run) => run.state !== "running");
  const appKept = ready.records_kept === "app";
  const setAuto = (key: Parameters<LearningAuto["set"]>[0], value: boolean) => {
    if (auto)
      void act(
        () => auto.set(key, value),
        () => t("bots.learning.autoFailed"),
      );
  };
  const decide = (item: LearningProposal, action: ProposalAction) =>
    void act(async () => {
      const state = await api.decide(item.proposal_id, action).finally(onDecided);
      if (current.current === botId && action === "apply" && state === "stale")
        setError(t("bots.learning.stale"));
    });

  return (
    <section
      ref={card}
      id={`bot-learning-${botId}`}
      tabIndex={-1}
      className="bot-learning-card"
      aria-label={t("bots.learning")}
    >
      <header>
        <h3>{t("bots.learning")}</h3>
      </header>
      {failed > 0 ? retry : null}
      <p>{tf("bots.learning.intro", { name })}</p>
      {appKept ? <p className="bots-note">{t("bots.memory.keptApp")}</p> : null}
      <div className="bots-actions">
        <button
          type="button"
          className="btn alt sm"
          disabled={off || running !== null}
          onClick={() => void act(() => api.start(botId, "reflect"))}
        >
          {t("bots.learning.reflect")}
        </button>
        <button
          type="button"
          className="btn alt sm"
          disabled={off || running !== null}
          onClick={() => void act(() => api.start(botId, "dream"))}
        >
          {t("bots.learning.dream")}
        </button>
        {ready.legacy_files > 0 ? (
          <button
            type="button"
            className="btn alt sm"
            disabled={off}
            onClick={() => void act(() => api.importLegacy(botId))}
          >
            {tn("bots.learning.import", ready.legacy_files, {
              count: formatCount(ready.legacy_files),
            })}
          </button>
        ) : null}
      </div>
      {running ? <p role="status">{t("bots.learning.running")}</p> : null}
      {ready.episodes.unreflected > 0 ? (
        <p className="bots-note">
          {tn("bots.learning.unreflected", ready.episodes.unreflected, {
            count: formatCount(ready.episodes.unreflected),
          })}
        </p>
      ) : null}
      {auto ? (
        <fieldset className="bot-learning-auto" disabled={off}>
          <label>
            <input
              type="checkbox"
              checked={auto.reflect}
              onChange={(event) => setAuto("bots.auto_reflect", event.target.checked)}
            />
            {t("bots.learning.autoReflect")}
          </label>
          <label>
            <input
              type="checkbox"
              checked={auto.dream}
              onChange={(event) => setAuto("bots.auto_dream", event.target.checked)}
            />
            {t("bots.learning.autoDream")}
          </label>
        </fieldset>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      <h4>{t("bots.learning.waiting")}</h4>
      {open.length === 0 ? <p className="bots-note">{t("bots.learning.none")}</p> : null}
      <ul className="bot-learning-list" aria-label={t("bots.learning.waiting")}>
        {open.map((item) => (
          <li key={item.proposal_id}>
            <strong>{t(`bots.learning.op.${item.op}`)}</strong>
            {item.claim ? <p className="bot-learning-claim">{item.claim}</p> : null}
            {item.target_claim ? (
              <p className="bot-learning-old">
                {tf(
                  item.op === "record_retire" ? "bots.learning.retire" : "bots.learning.replaces",
                  { claim: item.target_claim },
                )}
              </p>
            ) : null}
            {item.why ? <small>{tf("bots.learning.why", { why: item.why })}</small> : null}
            {item.evidence.some((entry) => entry.quote) ? (
              <details>
                <summary>{t("bots.learning.evidence")}</summary>
                <ul>
                  {item.evidence.map((entry, index) =>
                    entry.quote ? (
                      // biome-ignore lint/suspicious/noArrayIndexKey: quotes have no id of their own
                      <li key={index}>
                        <q>{entry.quote}</q>
                      </li>
                    ) : null,
                  )}
                </ul>
              </details>
            ) : null}
            <div className="bots-actions">
              <button
                type="button"
                className="btn go sm"
                disabled={
                  off ||
                  (item.op === "profile_add" && (appKept || bot.workspace?.policy !== "ordinary"))
                }
                onClick={() => decide(item, "apply")}
              >
                {t("bots.learning.apply")}
              </button>
              <button
                type="button"
                className="btn alt sm"
                disabled={off}
                onClick={() => decide(item, "reject")}
              >
                {t("bots.learning.reject")}
              </button>
            </div>
          </li>
        ))}
      </ul>
      {decided.length > 0 ? (
        <details>
          <summary>{t("bots.learning.recent")}</summary>
          <ul className="bot-learning-list">
            {decided.map((item) => (
              <li key={item.proposal_id}>
                <span>
                  {t(`bots.learning.op.${item.op}`)} · {t(STATE_KEYS[item.state])}
                </span>
                {item.claim ? <p className="bot-learning-claim">{item.claim}</p> : null}
                {item.state === "applied" && UNDOABLE.has(item.op) ? (
                  <button
                    type="button"
                    className="btn alt sm"
                    disabled={off}
                    onClick={() => decide(item, "undo")}
                  >
                    {t("bots.learning.undo")}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <h4>{tf("bots.learning.records", { name })}</h4>
      {!ready.records_readable ? (
        <p className="bots-note">{tf("bots.learning.recordsUnreadable", { name })}</p>
      ) : ready.records.length === 0 ? (
        <p className="bots-note">{tf("bots.learning.noRecords", { name })}</p>
      ) : (
        <ul className="bot-learning-list" aria-label={tf("bots.learning.records", { name })}>
          {ready.records.map((item) => (
            <li key={item.memory_id}>
              <p className="bot-learning-claim">{item.claim}</p>
              <small>
                {tn("bots.learning.uses", item.uses, {
                  uses: item.uses,
                  helpful: item.helpful,
                  harmful: item.harmful,
                })}
              </small>
              {item.no_room ? <small>{t("bots.learning.noRoom")}</small> : null}
            </li>
          ))}
        </ul>
      )}
      {finished.length > 0 ? (
        <details>
          <summary>{t("bots.learning.runs")}</summary>
          <ul className="bot-learning-list">
            {finished.map((run) => (
              <li key={run.run_id}>
                {run.state === "failed" && run.reason !== "proposals_full"
                  ? tf("bots.learning.run.failed", {
                      mode: t(MODE_KEYS[run.mode]),
                      reason: t(REASON_KEYS[run.reason] ?? "bots.learning.reason.other"),
                    })
                  : tf(
                      run.state === "failed"
                        ? "bots.learning.run.full"
                        : "bots.learning.run.summary",
                      {
                        mode: t(MODE_KEYS[run.mode]),
                        proposed: run.proposed,
                        rejected: run.rejected,
                      },
                    )}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {ready.tainted_sessions.length > 0 ? (
        <details>
          <summary>{t("bots.learning.tainted")}</summary>
          <p className="bots-note">{t("bots.learning.taintedHelp")}</p>
          {ready.tainted_sessions.length >= MARKS_SHOWN ? (
            <p className="bots-note">{tf("bots.learning.taintedCut", { count: MARKS_SHOWN })}</p>
          ) : null}
          <ul className="bot-learning-list">
            {ready.tainted_sessions.map((item) => (
              <li key={item.session_id}>
                <code>{item.session_id}</code> <small>{item.sources}</small>
                {item.removed_bot ? <small>{t("bots.learning.removed_bot")}</small> : null}
                <button
                  type="button"
                  className="btn alt sm"
                  disabled={off}
                  onClick={() => void act(() => api.untaint(item.session_id))}
                >
                  {t("bots.learning.clear")}
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
