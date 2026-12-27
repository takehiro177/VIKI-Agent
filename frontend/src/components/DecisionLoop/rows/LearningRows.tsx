/**
 * The Decision page's Learning row: placed between How VIKI is doing and Data, closed by default.
 * It composes the read-only parts (`rows/LearningParts.tsx`) around this row's own controls: the
 * on/off switch, a hidden settings key (`decision.learning`) read from `values` and saved through
 * `patch` exactly as `DoRow` reads and saves its own (the save pattern
 * of `rows/DoingRows.tsx`). The settings document updates `values` after `patch`; refreshing the page
 * also updates its learning status. Reset what VIKI learned asks the engine to forget its snapshot
 * (an `api.preference` call, not a settings write) and shares `SetupRows.tsx`'s `ConfirmLine`
 * rather than re-implementing the same confirm markup. `DecisionLoopPage.tsx` composes this row
 * like every other one; this file owns only its own fields, controls and copy.
 */
import { type ReactNode, useState } from "react";
import {
  FEEDBACK_REASONS,
  type FindingKind,
  type LearningInboxTriage,
  type LearningMessageDraft,
  type LearningProjectPlan,
  type LearningSavedCheck,
  type LearningSecondLookTrigger,
  type LearningView,
  type PreferenceBody,
} from "../../../clients/decisionLoop/types";
import type { DecisionRowsProps } from "../DecisionRow";
import { DecisionRow, focusRowHeading, SavingButton, Switch, useRowOpen } from "../DecisionRow";
import { failureLine, formatNumber, REASON_LABELS } from "../wording";
import {
  AllNumbers,
  CalibrationPart,
  calendarDate,
  QuestionsPart,
  WhatChanged,
} from "./LearningParts";
import { ConfirmLine } from "./SetupRows";

/** "label"/"labels" for the count it follows (matches `Launcher.tsx`'s own `itemsNeedYou` and
 * `SetupRows.tsx`'s own `heldBackWords`, each singular only at exactly 1). */
function labelWord(n: number): string {
  return n === 1 ? "feedback result" : "feedback results";
}

/** The three status words: off, below the label floor (honest that T and C are already moving;
 * only the topic and question weights wait for the floor), or learning. */
function learningStatus(learning: LearningView): string {
  if (!learning.enabled) return "Off";
  if (learning.labels < learning.min_labels) {
    return `Learning (${formatNumber(learning.labels)} of ${formatNumber(
      learning.min_labels,
    )} ${labelWord(learning.min_labels)})`;
  }
  return `Learning from ${formatNumber(learning.labels)} ${labelWord(learning.labels)}`;
}

/** `decision.learning`'s own default (contracts.py's `DecisionSettings.learning: bool = True`). */
function readLearningSetting(values: Readonly<Record<string, unknown>>): boolean {
  const raw = values["decision.learning"];
  return typeof raw === "boolean" ? raw : true;
}

const TRIGGER_LABELS = {
  long_task_look: "After a long task",
  correction_look: "After a correction",
} as const;

const PLAN_LABELS = {
  stalled_project: "For a stalled project",
  overdue_tasks: "For overdue tasks",
} as const;

const DRAFT_LABELS = {
  context_handoff: "For a nearly full chat",
  source_note: "For fetched pages",
} as const;

/** The words after each count of a yield line; a draft is used, not approved. */
interface YieldWords {
  made: string;
  accepted: string;
  rejected: string;
  /** Absent: the line has no fourth count. */
  nothing?: string;
  paused: string;
}

const PLAN_WORDS: YieldWords = {
  made: "started",
  accepted: "approved",
  rejected: "turned down",
  nothing: "found nothing",
  paused: "approved",
};

const DRAFT_WORDS: YieldWords = {
  made: "offered",
  accepted: "used",
  rejected: "turned down",
  nothing: "closed unused",
  paused: "used",
};

const CHECK_WORDS: YieldWords = {
  made: "offered",
  accepted: "used",
  rejected: "turned down",
  paused: "used",
};

const TRIAGE_WORDS: YieldWords = {
  made: "offered",
  accepted: "used",
  rejected: "turned down",
  nothing: "found nothing",
  paused: "used",
};

const KIND_PLURALS: Readonly<Record<FindingKind, string>> = {
  flaw: "Flaws",
  approach: "Better approaches",
  missing: "Missing pieces",
};

export interface LearningRowProps extends DecisionRowsProps {
  /** Injected for tests; defaults to the real clock (matches `DoRow`'s own `nowMs`). */
  nowMs?: number;
}

/** "Learning": what VIKI has learned from the user's answers, in bounds that never move a
 * limit, how well it matches the user, and Reset. */
export function LearningRow({
  page,
  values,
  writable,
  patch,
  api,
  onRefresh,
  nowMs = Date.now(),
  open: openProp,
  onToggle: onToggleProp,
}: LearningRowProps) {
  const [open, toggle] = useRowOpen(false, openProp, onToggleProp);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showNumbers, setShowNumbers] = useState(false);
  const [resetConfirming, setResetConfirming] = useState(false);
  const disabled = !writable || busy;
  const learning = page.learning;

  async function savePatch(changes: Record<string, unknown>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await patch(changes);
      onRefresh();
    } catch {
      setError("Couldn't save that change.");
    } finally {
      setBusy(false);
    }
  }

  async function handleReset(): Promise<void> {
    if (!writable) return;
    setBusy(true);
    setError(null);
    try {
      await api.preference({ name: "reset_learning" });
      setResetConfirming(false);
      focusRowHeading("learning");
      onRefresh();
    } catch (err) {
      setError(failureLine(err, "Couldn't save that change.", onRefresh));
    } finally {
      setBusy(false);
    }
  }

  // Like handleReset: a refused save shows the same line and leaves the page as it was.
  async function handlePreference(body: PreferenceBody): Promise<void> {
    if (!writable) return;
    setBusy(true);
    setError(null);
    try {
      await api.preference(body);
      focusRowHeading("learning"); // the pressed button goes with its pause
      onRefresh();
    } catch (err) {
      setError(failureLine(err, "Couldn't save that change.", onRefresh));
    } finally {
      setBusy(false);
    }
  }

  // One type's yield, shared by the second looks, the project plans and the message drafts:
  // counts (worded per kind), Not useful reasons and, while paused, Try again under a name of
  // its own.
  function yieldBlock(
    entry:
      | LearningSecondLookTrigger
      | LearningProjectPlan
      | LearningMessageDraft
      | LearningSavedCheck
      | LearningInboxTriage,
    label: string,
    words: YieldWords = PLAN_WORDS,
  ): ReactNode {
    const reasons = FEEDBACK_REASONS.filter((reason) => entry.reasons[reason] > 0);
    return (
      <div key={entry.candidate}>
        <p>{`${label}: ${entry.made} ${words.made}, ${entry.accepted} ${words.accepted}, ${entry.rejected} ${words.rejected}${
          words.nothing === undefined ? "" : `, ${entry.nothing} ${words.nothing}`
        }`}</p>
        {reasons.length > 0 ? (
          <p className="dloop-hint">{`Not useful: ${reasons
            .map((reason) => `${REASON_LABELS[reason]} ${entry.reasons[reason]}`)
            .join(", ")}`}</p>
        ) : null}
        {entry.paused ? (
          <>
            <p className="dloop-hint">{`Paused: fewer than 1 in 4 ${words.paused}.`}</p>
            <SavingButton
              className="btn alt sm"
              disabled={!writable}
              saving={busy}
              aria-label={`Try again: ${label}`}
              onClick={() =>
                void handlePreference({ name: "try_again", candidate: entry.candidate })
              }
            >
              Try again
            </SavingButton>
          </>
        ) : null}
      </div>
    );
  }

  return (
    <DecisionRow
      id="learning"
      name="Learning"
      description="Use your feedback to adjust which suggestions appear and when."
      status={learningStatus(learning)}
      open={open}
      onToggle={toggle}
      control={
        <>
          <Switch
            checked={readLearningSetting(values)}
            labelledBy="learning-heading"
            disabled={disabled}
            onChange={(next) => void savePatch({ "decision.learning": next })}
          />
          {error !== null ? (
            <p role="alert" className="dloop-error">
              {error}
            </p>
          ) : null}
        </>
      }
    >
      <p>
        {learning.enabled
          ? "Mark a reminder Useful to help VIKI recognize similar suggestions. Stop these mutes that topic."
          : "Turn on learning to adjust suggestions based on your feedback."}
      </p>
      <p className="dloop-hint">Your quiet hours, alert limits and permissions stay as set.</p>
      {learning.since !== null ? (
        <p className="dloop-hint">{`Learning since ${calendarDate(learning.since)}`}</p>
      ) : null}
      <details className="dloop-details">
        <summary>Learning details and statistics</summary>
        <p>VIKI learns from your feedback, weekly reviews and the reminders you open or act on.</p>
        <p>{`Timing can adjust first. Topic preferences need at least ${formatNumber(learning.min_labels)} model decisions with feedback, including 3 positive and 3 negative results.`}</p>
        <WhatChanged learning={learning} nowMs={nowMs} />
        <button
          type="button"
          className="btn txt sm"
          aria-expanded={showNumbers}
          aria-controls="learning-numbers"
          onClick={() => setShowNumbers((was) => !was)}
        >
          {showNumbers ? "Hide all numbers" : "Show all numbers"}
        </button>
        {showNumbers ? <AllNumbers learning={learning} /> : null}
      </details>
      <details className="dloop-details">
        <summary>Prediction accuracy</summary>
        <h3>How well it matches you</h3>
        <CalibrationPart calibration={learning.calibration} />
        <h3>Each question</h3>
        <QuestionsPart questions={learning.questions} />
      </details>
      <details className="dloop-details">
        <summary>Second looks</summary>
        <p>
          After 10 answers, VIKI pauses a review type if you approve fewer than 1 in 4. Empty
          reviews don’t count. Five rejections in a row pause that kind of finding.
        </p>
        {learning.second_looks.triggers.map((trigger) =>
          yieldBlock(trigger, TRIGGER_LABELS[trigger.candidate]),
        )}
        {learning.second_looks.kinds
          .filter((entry) => entry.rejected_in_a_row > 0)
          .map((entry) => (
            <div key={entry.kind}>
              <p>{`${KIND_PLURALS[entry.kind]}: turned down ${entry.rejected_in_a_row} in a row${
                entry.paused ? " - suggestions paused" : ""
              }`}</p>
              {entry.paused ? (
                <SavingButton
                  className="btn alt sm"
                  disabled={!writable}
                  saving={busy}
                  aria-label={`Show these again: ${KIND_PLURALS[entry.kind]}`}
                  onClick={() => void handlePreference({ name: "raise_again", kind: entry.kind })}
                >
                  Show these again
                </SavingButton>
              ) : null}
            </div>
          ))}
      </details>
      <details className="dloop-details">
        <summary>Project plans</summary>
        <p>
          After 10 results, VIKI pauses plans with fewer than 1 in 4 approved. An empty plan counts
          as unapproved.
        </p>
        {learning.project_plans.map((plan) => yieldBlock(plan, PLAN_LABELS[plan.candidate]))}
      </details>
      <details className="dloop-details">
        <summary>Message drafts</summary>
        <p>
          VIKI pauses a draft type if you use fewer than 1 in 4 after 10 offers. Selecting the draft
          counts as using it.
        </p>
        {learning.message_drafts.map((draft) =>
          yieldBlock(draft, DRAFT_LABELS[draft.candidate], DRAFT_WORDS),
        )}
      </details>
      <details className="dloop-details">
        <summary>Inbox suggestions</summary>
        <p>
          VIKI pauses inbox suggestions if you use fewer than 1 in 4 after 10 results. Opening
          triage or choosing Useful counts as use. Unanswered offers don’t count.
        </p>
        {learning.inbox_triage.map((entry) => yieldBlock(entry, "Before you triage", TRIAGE_WORDS))}
      </details>
      {page.missions.checks !== null ? (
        <details className="dloop-details">
          <summary>Saved checks</summary>
          <p>
            After 10 answers, VIKI pauses checks if you choose Run checks or Useful fewer than 1 in
            4 times. Unanswered offers don’t count.
          </p>
          {learning.saved_checks.map((check) => yieldBlock(check, "On a new commit", CHECK_WORDS))}
        </details>
      ) : null}
      {resetConfirming ? (
        <ConfirmLine
          text="Reset VIKI's learned values to their starting values? Your recorded decisions and feedback stay."
          confirmLabel="Reset"
          openerId="learning-reset"
          busy={busy}
          onConfirm={() => void handleReset()}
          onCancel={() => setResetConfirming(false)}
        />
      ) : (
        <SavingButton
          id="learning-reset"
          className="btn txt sm"
          disabled={!writable}
          saving={busy}
          onClick={() => setResetConfirming(true)}
        >
          Reset what VIKI learned
        </SavingButton>
      )}
    </DecisionRow>
  );
}
