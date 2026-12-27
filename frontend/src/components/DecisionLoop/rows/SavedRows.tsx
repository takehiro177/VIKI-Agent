/**
 * The Decision page's "Saved actions" row: the actions the owner saved from an offer in Approvals.
 * Each shows its state with `StateMark` (shadow reads "In shadow", ready "Ready to turn on", on
 * "On"; a retired one has no mark), its title, the Muted and Paused words, and while it is in
 * shadow or ready what it would have raised since it was saved, with up to five examples.
 * Controls: Turn on (only when ready), By itself (a switch, only when the action has a plan step
 * and is not retired), Mute or Unmute, Retire (after an inline "Retire for good?") and Try again
 * (only when paused). Every control is one `api.preference` call; the page it answers is handed to
 * `onPage` so the row shows it, and a failed call shows one line and changes nothing. Built from
 * the row kit (`DecisionRow`).
 */
import { useId, useState } from "react";
import type {
  PageView,
  PreferenceBody,
  SavedActionName,
  SavedActionView,
} from "../../../clients/decisionLoop/types";
import { t, tf } from "../../../i18n/t";
import { StateMark } from "../../LeftRail/StateMark";
import type { DecisionRowsProps } from "../DecisionRow";
import { DecisionRow, focusRowHeading, SavingButton, Switch, useRowOpen } from "../DecisionRow";
import { failureLine, relativeTime } from "../wording";
import { ConfirmLine } from "./SetupRows";

export interface SavedRowProps extends DecisionRowsProps {
  /** Shows the page a preference call answered. */
  onPage?: (page: PageView) => void;
  /** Injected for tests; defaults to the real clock. */
  nowMs?: number;
}

/** The server only sends a saved action's own name here; narrow it for the request body. */
function savedName(row: SavedActionView): SavedActionName {
  return row.name as SavedActionName;
}

const STATE_MARK = {
  shadow: "ready",
  ready: "needs",
  on: "done",
} as const;

export function SavedRow({
  page,
  writable,
  api,
  onPage,
  onRefresh,
  nowMs = Date.now(),
  open: openProp,
  onToggle: onToggleProp,
}: SavedRowProps) {
  const [open, toggle] = useRowOpen(false, openProp, onToggleProp);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retiring, setRetiring] = useState<string | null>(null);
  const uid = useId();
  const disabled = !writable || busy;
  const rows = page.saved_actions;

  async function send(body: PreferenceBody): Promise<void> {
    if (disabled) return;
    setBusy(true);
    setError(null);
    try {
      const next = await api.preference(body);
      onPage?.(next);
      if (body.name === "retire") setRetiring(null);
      // The pressed button is gone from the page this answered.
      if (["retire", "turn_on", "try_again"].includes(body.name)) focusRowHeading("saved");
    } catch (err) {
      setError(failureLine(err, t("decision_page.saved.error"), onRefresh));
    } finally {
      setBusy(false);
    }
  }

  return (
    <DecisionRow
      id="saved"
      name={t("decision_page.saved.name")}
      status={
        rows.length === 0
          ? t("decision_page.saved.status.none")
          : tf("decision_page.saved.status.some", { n: rows.length })
      }
      control={null}
      open={open}
      onToggle={toggle}
    >
      {rows.length === 0 ? <p className="dloop-hint">{t("decision_page.saved.empty")}</p> : null}
      {rows.length > 0 ? (
        <ul className="dloop-saved-list">
          {rows.map((row) => {
            const retired = row.state === "retired";
            const name = savedName(row);
            const labelId = `${uid}-${row.name}-by-itself`;
            const word = t(`decision_page.saved.state.${row.state}`);
            const count = row.shadow?.count ?? 0;
            return (
              <li key={row.name} className="dloop-saved-item">
                <div className="dloop-saved-head">
                  {row.state === "retired" ? null : (
                    <StateMark state={STATE_MARK[row.state]} word={word} />
                  )}
                  <span className="dloop-saved-title">{row.title}</span>
                  <span className="dloop-saved-words">
                    {[
                      word,
                      row.muted ? t("decision_page.saved.muted") : null,
                      row.paused ? t("decision_page.saved.paused") : null,
                    ]
                      .filter((w): w is string => w !== null)
                      .join(" · ")}
                  </span>
                </div>
                {row.shadow !== null && (row.state === "shadow" || row.state === "ready") ? (
                  <div className="dloop-saved-shadow">
                    <p className="dloop-hint">
                      {tf(
                        count === 1
                          ? "decision_page.saved.would_have.one"
                          : "decision_page.saved.would_have.other",
                        { n: count },
                      )}
                    </p>
                    {row.shadow.examples.length > 0 ? (
                      <ul className="dloop-saved-examples">
                        {row.shadow.examples.slice(0, 5).map((example) => (
                          <li key={`${example.at}:${example.what}`}>
                            {`${example.what} · ${relativeTime(example.at, nowMs)}`}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ) : null}
                {retired ? null : (
                  <div className="dloop-button-row">
                    {row.state === "ready" ? (
                      <SavingButton
                        className="btn go sm"
                        disabled={!writable}
                        saving={busy}
                        onClick={() => void send({ name: "turn_on", candidate: name })}
                      >
                        {t("decision_page.saved.turn_on")}
                      </SavingButton>
                    ) : null}
                    {row.by_itself !== null ? (
                      <span className="dloop-saved-switch">
                        <span id={labelId}>{t("decision_page.saved.by_itself")}</span>
                        <Switch
                          checked={row.by_itself}
                          labelledBy={labelId}
                          disabled={disabled}
                          onChange={(on) =>
                            void send({
                              name: on ? "by_itself_on" : "by_itself_off",
                              candidate: name,
                            })
                          }
                        />
                      </span>
                    ) : null}
                    <SavingButton
                      className="btn alt sm"
                      disabled={!writable}
                      saving={busy}
                      onClick={() =>
                        void send({ name: row.muted ? "unmute" : "mute", candidate: name })
                      }
                    >
                      {row.muted ? t("decision_page.saved.unmute") : t("decision_page.saved.mute")}
                    </SavingButton>
                    {row.paused ? (
                      <SavingButton
                        className="btn alt sm"
                        disabled={!writable}
                        saving={busy}
                        onClick={() => void send({ name: "try_again", candidate: name })}
                      >
                        {t("decision_page.saved.try_again")}
                      </SavingButton>
                    ) : null}
                    {retiring === row.name ? (
                      <ConfirmLine
                        text={t("decision_page.saved.retire_confirm")}
                        confirmLabel={t("decision_page.saved.retire_yes")}
                        openerId={`${uid}-${row.name}-retire`}
                        busy={busy}
                        onConfirm={() => void send({ name: "retire", candidate: name })}
                        onCancel={() => setRetiring(null)}
                      />
                    ) : (
                      <SavingButton
                        id={`${uid}-${row.name}-retire`}
                        className="btn alt sm"
                        disabled={!writable}
                        saving={busy}
                        onClick={() => setRetiring(row.name)}
                      >
                        {t("decision_page.saved.retire")}
                      </SavingButton>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : null}
      {error !== null ? (
        <p role="alert" className="dloop-error">
          {error}
        </p>
      ) : null}
    </DecisionRow>
  );
}
