/** The owner's open proposals in this vault. Only the reversible additions have an Apply button. */
import { useEffect, useRef, useState } from "react";
import {
  type BotLearningApi,
  BotLearningApiError,
  type TeamProposal,
} from "../../clients/messaging/botLearningApi";
import type { BotRow } from "../../clients/messaging/botsApi";
import { t, tf } from "../../i18n/t";
import { botName } from "./team";
import "./BotLearningCard.css";

interface TeamLessonsProps {
  api: BotLearningApi;
  workspaceId: string;
  bots: BotRow[];
  disabled: boolean;
  refresh: number;
  onOpen(botId: string): void;
  onDecided?(): void;
}

function eligible(bot: BotRow, item: TeamProposal) {
  if (!bot.workspace?.active || !bot.profile || bot.profile.archived || item.state !== "open")
    return false;
  return (
    item.op === "lesson_add" ||
    item.op === "fact_add" ||
    (item.op === "profile_add" && bot.workspace.policy === "ordinary")
  );
}

export function TeamLessons({
  api,
  workspaceId,
  bots,
  disabled,
  refresh,
  onOpen,
  onDecided,
}: TeamLessonsProps) {
  const [items, setItems] = useState<TeamProposal[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState("");
  const batch = useRef<object | null>(null);
  const card = useRef<HTMLElement>(null);
  // The row whose button takes the keyboard focus the answered row's button held; "" for none left.
  const focusNext = useRef<string | null>(null);

  // A decision already sent may finish after leaving the vault. Send no further decisions.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each client and vault owns its own list and batch
  useEffect(() => {
    setItems([]);
    setBusy(false);
    setReport("");
    setFailed(false);
    return () => {
      batch.current = null;
    };
  }, [api, workspaceId]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh and attempt explicitly request a fresh list
  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    void api.openAll(controller.signal).then(
      (value) => {
        if (controller.signal.aborted) return;
        setFailed(false);
        setItems(value.workspace_id === workspaceId ? value.proposals : []);
      },
      () => {
        // The rows already here still wait for an answer.
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [api, workspaceId, refresh, attempt, busy]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the buttons take the focus once they are on again
  useEffect(() => {
    const next = focusNext.current;
    if (busy || next === null) return;
    focusNext.current = null;
    const row = [...(card.current?.querySelectorAll<HTMLElement>("li") ?? [])].find(
      (item) => item.dataset.proposal === next,
    );
    (
      row?.querySelector<HTMLElement>("button") ??
      card.current?.querySelector<HTMLElement>('[role="status"]')
    )?.focus();
  }, [busy, items]);

  const groups = bots
    .filter((bot) => bot.workspace_id === workspaceId)
    .map((bot) => ({ bot, rows: items.filter((item) => item.bot_id === bot.bot_id) }))
    .filter((group) => group.rows.length > 0);
  const total = groups.reduce((sum, group) => sum + group.rows.length, 0);
  // The server sends at most 200 (fewer very long ones), so a full answer may have left some out.
  const capped = items.length >= 200;
  const additions = groups.flatMap(({ bot, rows }) => rows.filter((item) => eligible(bot, item)));
  const off = disabled || busy;
  const current = useRef({ bots, disabled });
  current.current = { bots, disabled };

  async function decide(snapshot: TeamProposal[], action: "apply" | "reject") {
    if (off || batch.current || !snapshot.length) return;
    const token = {};
    batch.current = token;
    const held = card.current?.contains(document.activeElement) === true;
    const answered = new Set<string>();
    setBusy(true);
    setReport("");
    const counts = { applied: 0, stale: 0, failed: 0 };
    let unanswered = 0;
    // Recheck access to each displayed proposal without adding anything that arrived later.
    for (const item of snapshot) {
      if (batch.current !== token) return;
      const bot = current.current.bots.find(
        (row) => row.workspace_id === workspaceId && row.bot_id === item.bot_id,
      );
      if (current.current.disabled || !bot || !eligible(bot, item)) {
        counts.failed++;
        continue;
      }
      try {
        const state = await api.decide(item.proposal_id, action);
        if (state !== "open") answered.add(item.proposal_id);
        if (state === "stale") counts.stale++;
        else if (action === "apply" && state === "applied") counts.applied++;
        else if (action !== "reject" || state !== "rejected") counts.failed++;
      } catch (error) {
        if (
          error instanceof BotLearningApiError &&
          (error.code === "conflict" || error.code === "stale")
        ) {
          counts.stale++;
          answered.add(item.proposal_id);
        } else if (
          error instanceof BotLearningApiError &&
          (error.status === 0 || error.code === "intake_timeout")
        )
          unanswered++;
        else counts.failed++;
      }
    }
    if (batch.current !== token) return;
    batch.current = null;
    if (held) {
      const shown = groups.flatMap((group) => group.rows.map((row) => row.proposal_id));
      const from = shown.indexOf(snapshot[0]?.proposal_id ?? "");
      const left = (id: string) => !answered.has(id);
      focusNext.current = shown.slice(from).find(left) ?? shown.findLast(left) ?? "";
    }
    setItems((rows) => rows.filter((row) => !answered.has(row.proposal_id)));
    setBusy(false);
    setAttempt((value) => value + 1);
    const decided = counts.applied + counts.stale + counts.failed > 0;
    const said = [
      ...(decided && action === "apply" ? [tf("bots.lessons.done", counts)] : []),
      ...(action === "reject" && counts.stale ? [t("bots.lessons.reject_stale")] : []),
      ...(action === "reject" && counts.failed ? [t("bots.lessons.not_rejected")] : []),
      ...(unanswered ? [tf("worktrees.outside.unanswered", { count: unanswered })] : []),
    ];
    if (said.length) setReport(said.join(" "));
    onDecided?.();
  }

  if (!total && !failed && !report) return null;
  return (
    <section
      ref={card}
      className="bot-learning-card team-lessons"
      aria-label={t("bots.home.lessons.title")}
    >
      {failed ? (
        <div className="bots-actions">
          <p role="alert">{t("bots.home.lessons.failed")}</p>
          <button
            type="button"
            className="btn alt sm"
            disabled={off}
            onClick={() => setAttempt((value) => value + 1)}
          >
            {t("bots.learning.retry")}
          </button>
        </div>
      ) : null}
      {report ? (
        <p role="status" tabIndex={-1}>
          {report}
        </p>
      ) : null}
      {total ? (
        <header className="bots-actions">
          <h2>
            {total === 1 && !capped
              ? t("bots.lessons.one")
              : tf("bots.lessons.count", { count: capped ? `${total}+` : total })}
          </h2>
          {additions.length ? (
            <button
              type="button"
              className="btn go sm"
              disabled={off}
              onClick={() => void decide(additions, "apply")}
            >
              {t("bots.lessons.applyAll")}
            </button>
          ) : null}
          {additions.length && additions.length < total ? (
            <small className="bots-note">
              {tf("bots.lessons.eligible", { count: additions.length })}
            </small>
          ) : null}
        </header>
      ) : null}
      {groups.map(({ bot, rows }) => (
        <div key={bot.bot_id}>
          <h3>{botName(bot)}</h3>
          <ul className="bot-learning-list" aria-label={botName(bot)}>
            {rows.map((item) => {
              const id = `team-proposal-${item.proposal_id}`;
              return (
                <li key={item.proposal_id} data-proposal={item.proposal_id}>
                  <strong>{t(`bots.learning.op.${item.op}`)}</strong>
                  <p id={id} className="bot-learning-claim">
                    {item.claim || item.target_claim}
                  </p>
                  {item.why ? <small>{tf("bots.learning.why", { why: item.why })}</small> : null}
                  {item.evidence.map((entry, index) =>
                    entry.quote || entry.card ? (
                      // biome-ignore lint/suspicious/noArrayIndexKey: evidence has no unique id and stays fixed per proposal
                      <small key={index}>
                        {entry.card ? <code>{entry.card}</code> : null}{" "}
                        {entry.quote ? <q>{entry.quote}</q> : null}
                      </small>
                    ) : null,
                  )}
                  <div className="bots-actions">
                    {eligible(bot, item) ? (
                      <>
                        <button
                          type="button"
                          className="btn go sm"
                          aria-describedby={id}
                          disabled={off}
                          onClick={() => void decide([item], "apply")}
                        >
                          {t("bots.learning.apply")}
                        </button>
                        <button
                          type="button"
                          className="btn alt sm"
                          aria-describedby={id}
                          disabled={off}
                          onClick={() => void decide([item], "reject")}
                        >
                          {t("bots.learning.reject")}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn alt sm"
                        aria-describedby={id}
                        disabled={off}
                        onClick={() => onOpen(bot.bot_id)}
                      >
                        {t("bots.home.lessons.open")}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </section>
  );
}
