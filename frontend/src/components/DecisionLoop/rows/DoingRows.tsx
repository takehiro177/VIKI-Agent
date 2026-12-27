/**
 * The Decision page's "doing" rows: what VIKI is
 * allowed to do on its own and how its decisions have gone lately. Each export is one full row built from the row kit (`DecisionRow`, `Choice` in
 * `../DecisionRow`) and the `dloop-` styles in `../DecisionLoopPage.css`; every row defaults
 * closed, matching Messaging's independently-disclosed sections — `open`/`onToggle` let
 * the Decision page control that instead, falling back to this same per-row state and default
 * when a row is mounted alone, as its tests do (`useRowOpen`, `../DecisionRow`).
 *
 * `Choice` takes `disabled`, but jsdom still fires a disabled radio's `onChange` on a
 * synthetic `fireEvent.click` (it does not replay a real browser's click-suppression for a
 * disabled control), so the plan brake choice below guards the write in `onChange` too,
 * as defence in depth, even though the radios themselves grey out.
 */

import { useEffect, useId, useRef, useState } from "react";
import {
  DecisionLoopApiError,
  type FeedbackValue,
  type HeldBackRow,
  type MissionView,
  type PageView,
} from "../../../clients/decisionLoop/types";
import { t } from "../../../i18n/t";
import { runElapsed } from "../../../state/runGroups";
import { unanswered } from "../../Decisions/approvalExecutor";
import { formatT } from "../../StatusBar/PlanLimitMeter";
import {
  Choice,
  type ChoiceOption,
  DecisionRow,
  type DecisionRowsProps,
  focusRowHeading,
  SavingButton,
  Switch,
  useRowOpen,
} from "../DecisionRow";
import {
  candidateLabel,
  failureLine,
  formatNumber,
  localClock,
  RULES_ONLY_MODEL_STATES,
} from "../wording";
import { localDate } from "./DataParts";
import type { DataFocus } from "./DataRows";
import { type Grant, GrantLine } from "./GrantLine";

const FEEDBACK_WORDS: Readonly<Record<FeedbackValue, string>> = {
  useful: "Useful",
  wrong: "Not useful",
  later: "Not now",
  mute: "Stopped",
  missed: "Should have told me",
  right_to_hold: "Right to hold",
};

const COUNT_ORDER: readonly (keyof PageView["counts"])[] = [
  "shown",
  "useful",
  "wrong",
  "later",
  "mute",
  "missed",
  "right_to_hold",
];

const COUNT_WORDS: Readonly<Record<keyof PageView["counts"], string>> = {
  shown: "shown",
  useful: "useful",
  wrong: "not useful",
  later: "not now",
  mute: "stopped",
  missed: "should have told me",
  right_to_hold: "right to hold",
};

function grantOf(value: unknown, fallback: Grant): Grant {
  return value === "off" || value === "ask" || value === "allowed" ? value : fallback;
}

const BRAKE_OPTIONS: readonly ChoiceOption<string>[] = [
  { value: "off", label: "Off" },
  { value: "50", label: "50%" },
  { value: "80", label: "80%" },
  { value: "95", label: "95%" },
];

function brakeOf(value: unknown): string {
  return BRAKE_OPTIONS.some((option) => option.value === value) ? (value as string) : "80";
}

/** The notes a grant line shows: each candidate that is not `false`, in order. */
function notesOf(...candidates: readonly (string | false)[]): string[] {
  return candidates.filter((note): note is string => note !== false);
}

function limitOf(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10
    ? value
    : fallback;
}

export interface DoRowProps extends DecisionRowsProps {
  /** Opens the given chat; every running mission's "Open" calls this with its own session id. */
  onOpenChat: (sessionId: string) => void;
  /** Injected for tests; defaults to the real clock. */
  nowMs?: number;
}

/** "What VIKI may do": one legend, the chats VIKI started (each stoppable from this row), a grant
 * line with its daily limit for each kind of work, and the plan brake with the fixed line no grant
 * lifts. */
export function DoRow({
  page,
  values,
  writable,
  patch,
  api,
  onRefresh,
  onOpenChat,
  nowMs = Date.now(),
  open: openProp,
  onToggle: onToggleProp,
}: DoRowProps) {
  const [open, toggle] = useRowOpen(false, openProp, onToggleProp);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const uid = useId();
  const disabled = !writable || busy;
  const { running, workers, today, limits, team, look, second_look, project_plan, inbox, checks } =
    page.missions;
  const runningCount = running.length + workers.length + team.running + (checks?.running ?? 0);

  async function savePatch(changes: Record<string, unknown>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await patch(changes);
      // The "Today: N of M" lines and the hold take the saved value from the page.
      onRefresh();
    } catch {
      setError("Could not save that change. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function saveGrant(key: string): (grant: Grant) => void {
    return (grant) => void savePatch({ [key]: grant });
  }

  function saveLimit(key: string, value: number): void {
    void savePatch({ [key]: value });
  }

  /** Reads the page again whatever the answer, since the list on screen may be out of date. A
   * chat that had already ended (`unknown_item`) is stopped, so it is no failure. */
  async function runStop(request: () => Promise<unknown>, failure: string): Promise<void> {
    setBusy(true);
    setError(null);
    let problem: string | null = null;
    try {
      await request();
    } catch (err) {
      if (!(err instanceof DecisionLoopApiError && err.code === "unknown_item"))
        problem = unanswered(err) ? t("decision_page.unanswered") : failure;
    }
    if (problem === null)
      focusRowHeading("do"); // the pressed button goes with its chat
    else setError(problem);
    setBusy(false);
    onRefresh();
  }

  const stop = (missionId: string) =>
    runStop(() => api.stopMission(missionId), "Could not stop that chat. Try again.");
  const stopWorker = (sessionId: string) =>
    runStop(() => api.stopWorker(sessionId), "Could not stop that chat. Try again.");
  const stopAll = () =>
    runStop(() => api.stopAllMissions(), "Could not stop those chats. Try again.");

  const prepare = grantOf(values["decision.grant.prepare"], "allowed");
  const run = grantOf(values["decision.grant.run"], "ask");
  const draftsLimit = limitOf(values["decision.limit.drafts"], 5);
  const chatsLimit = limitOf(values["decision.limit.chats"], 3);
  const changesLimit = limitOf(values["decision.limit.changes"], 3);
  const teamGrant = grantOf(values["decision.grant.team"], "ask");
  const teamLimit = limitOf(values["decision.limit.team"], 4);
  const lookGrant = grantOf(values["decision.grant.look"], "allowed");
  const lookLimit = limitOf(values["decision.limit.look"], 3);
  const secondLookGrant = grantOf(values["decision.grant.second_look"], "allowed");
  const secondLookLimit = limitOf(values["decision.limit.second_look"], 3);
  const projectPlanGrant = grantOf(values["decision.grant.project_plan"], "allowed");
  const projectPlanLimit = limitOf(values["decision.limit.project_plan"], 3);
  const messageDraftLimit = limitOf(values["decision.limit.message_draft"], 3);
  const inboxGrant = grantOf(values["decision.grant.inbox_triage"], "allowed");
  const inboxLimit = limitOf(values["decision.limit.inbox_triage"], 3);
  const ideasOn = values["decision.ideas"] !== false;
  const ideaLimit = limitOf(values["decision.limit.idea"], 3);
  const checkGrant = grantOf(values["decision.grant.check"], "ask");
  const checkLimit = limitOf(values["decision.limit.check"], 3);
  const handoffs = values["decision.team.handoffs"] === true;
  const brake = brakeOf(values["decision.plan_brake"]);
  const holding =
    page.missions.hold !== null &&
    (prepare === "allowed" ||
      run === "allowed" ||
      teamGrant === "allowed" ||
      lookGrant === "allowed" ||
      secondLookGrant === "allowed" ||
      projectPlanGrant === "allowed" ||
      inboxGrant === "allowed");
  const status =
    runningCount > 0
      ? `${runningCount} running`
      : prepare === "off" &&
          run === "off" &&
          teamGrant === "off" &&
          lookGrant === "off" &&
          secondLookGrant === "off" &&
          projectPlanGrant === "off" &&
          inboxGrant === "off" &&
          (checks === null || checkGrant === "off")
        ? "Off"
        : holding
          ? "Holding"
          : "On";

  const rulesOnly = RULES_ONLY_MODEL_STATES.has(page.model.state);
  const noTasks = values["decision.watch.tasks"] === false;
  const noVaultChanges = values["decision.watch.vault_changes"] === false;
  const taskNotes = notesOf(
    rulesOnly && t("decision_page.do.needs_model_tasks"),
    noTasks && t("decision_page.do.dep.tasks"),
  );
  // Which watch switch stops the upkeep proposals, one note only: Self-improvement gates them all,
  // then Vault changes (note pairs) and Tasks due (ticked tasks) each gate their own part.
  const upkeepWatchNote =
    values["decision.watch.improve"] === false
      ? t("decision_page.do.dep.improve")
      : noVaultChanges && noTasks
        ? t("decision_page.do.dep.upkeep")
        : noVaultChanges
          ? t("decision_page.do.dep.upkeep_links")
          : noTasks
            ? t("decision_page.do.dep.upkeep_tasks")
            : false;

  return (
    <DecisionRow
      id="do"
      name="What VIKI may do"
      status={status}
      control={null}
      open={open}
      onToggle={toggle}
    >
      <dl className="dloop-legend">
        <dt>Off</dt>
        <dd>{t("decision_page.do.legend.off")}</dd>
        <dt>Ask first</dt>
        <dd>{t("decision_page.do.legend.ask")}</dd>
        <dt>Allowed</dt>
        <dd>{t("decision_page.do.legend.allowed")}</dd>
      </dl>
      <p className="dloop-hint">{t("decision_page.do.legend.drafts")}</p>
      <div className="dloop-subgroup">
        <h4 className="dloop-subhead">Running chats</h4>
        {running.length > 0 || workers.length > 0 ? (
          <ul>
            {running.map((mission: MissionView) => (
              <li key={mission.mission_id}>
                <span>{`${mission.title} — running ${runElapsed(
                  Math.max(0, nowMs - Date.parse(mission.started_at)),
                )}`}</span>
                <button
                  type="button"
                  className="btn alt sm"
                  onClick={() => onOpenChat(mission.session_id)}
                >
                  Open
                </button>
                <SavingButton
                  className="btn alt sm"
                  disabled={!writable}
                  saving={busy}
                  onClick={() => void stop(mission.mission_id)}
                >
                  Stop
                </SavingButton>
              </li>
            ))}
            {workers.map((worker) => (
              <li key={worker.session_id}>
                <span>{`Worker in ${worker.worktree} — running ${runElapsed(
                  Math.max(0, nowMs - Date.parse(worker.started_at)),
                )}`}</span>
                <button
                  type="button"
                  className="btn alt sm"
                  onClick={() => onOpenChat(worker.session_id)}
                >
                  Open
                </button>
                <SavingButton
                  className="btn alt sm"
                  disabled={!writable}
                  saving={busy}
                  onClick={() => void stopWorker(worker.session_id)}
                >
                  Stop
                </SavingButton>
              </li>
            ))}
          </ul>
        ) : null}
        {team.running > 0 ? <p>{`Bot runs VIKI started, still running: ${team.running}`}</p> : null}
        {checks !== null && checks.running > 0 ? (
          <p>{`Saved-check runs VIKI started, still running: ${checks.running}`}</p>
        ) : null}
        <div className="dloop-button-row">
          <SavingButton
            className="btn alt sm"
            disabled={!writable}
            saving={busy}
            onClick={() => void stopAll()}
          >
            Stop all
          </SavingButton>
        </div>
        <p className="dloop-hint">{t("decision_page.do.stop_all_hint")}</p>
      </div>
      <div className="dloop-subgroup">
        <h4 className="dloop-subhead">{t("decision_page.do.review")}</h4>
        <p className="dloop-hint">{t("decision_page.do.review_hint")}</p>
        <GrantLine
          label="Prepare drafts"
          hint={t("decision_page.hint.prepare")}
          grant={prepare}
          onGrant={saveGrant("decision.grant.prepare")}
          limits={[
            {
              key: "decision.limit.drafts",
              label: "Daily limit: drafts",
              value: draftsLimit,
              today: `Today: ${today.prepare} of ${limits.prepare} drafts`,
            },
            {
              key: "decision.limit.message_draft",
              label: "Daily limit: message drafts",
              value: messageDraftLimit,
              today: `Today: ${page.message_drafts.today} of ${page.message_drafts.limit} message drafts`,
            },
          ]}
          onLimit={saveLimit}
          notes={taskNotes}
          more={
            <p className="dloop-hint">
              Under Prepare drafts, VIKI also offers a message for the chat you have open in a
              vault: a handoff when its context is 70% full or more, or literature notes for the web
              pages your last reply fetched. A draft goes into your message box only when you select
              it, under Ask first and Allowed alike.
            </p>
          }
          disabled={!writable}
          saving={busy}
        />
        <GrantLine
          label="Look on my behalf"
          hint={t("decision_page.hint.look")}
          grant={lookGrant}
          onGrant={saveGrant("decision.grant.look")}
          limits={[
            {
              key: "decision.limit.look",
              label: "Daily limit: looks VIKI starts",
              value: lookLimit,
              today: `Today: ${look.today} of ${look.limit} looks`,
            },
          ]}
          onLimit={saveLimit}
          more={
            <p className="dloop-hint">
              When a trusted project's uncommitted changes have not changed for a day or more, VIKI
              starts a chat there in plan mode to look them over; it waits for your approval before
              it changes anything. Ask first offers Take a look in VIKI's launcher instead.
            </p>
          }
          disabled={!writable}
          saving={busy}
        />
        <GrantLine
          label="Take a second look at my work"
          hint={t("decision_page.hint.second_look")}
          grant={secondLookGrant}
          onGrant={saveGrant("decision.grant.second_look")}
          limits={[
            {
              key: "decision.limit.second_look",
              label: "Daily limit: second looks VIKI starts",
              value: secondLookLimit,
              today: `Today: ${second_look.today} of ${second_look.limit} second looks`,
            },
          ]}
          onLimit={saveLimit}
          more={
            <p className="dloop-hint">
              When a long task or work you corrected finishes in the chat you have open and edited
              notes, VIKI starts a chat in plan mode to look the work over and present one flaw,
              better approach or missing piece as a plan; it waits for your approval before it
              changes anything. Ask first offers Take a second look in VIKI's launcher instead.
            </p>
          }
          disabled={!writable}
          saving={busy}
        />
        <GrantLine
          label="Plan next steps for my projects"
          hint={t("decision_page.hint.project_plan")}
          grant={projectPlanGrant}
          onGrant={saveGrant("decision.grant.project_plan")}
          limits={[
            {
              key: "decision.limit.project_plan",
              label: "Daily limit: project plans VIKI starts",
              value: projectPlanLimit,
              today: `Today: ${project_plan.today} of ${project_plan.limit} project plans`,
            },
          ]}
          onLimit={saveLimit}
          notes={notesOf(noTasks && t("decision_page.do.dep.overdue"))}
          more={
            <p className="dloop-hint">
              When nothing in an active project has changed for two weeks, or a project's tasks are
              three days or more overdue, VIKI starts a chat in plan mode: for the project it
              proposes three next actions, and for the tasks it proposes ticking the done ones and
              new dates for the rest; it waits for your approval before it changes anything. Ask
              first offers Plan next steps or Check these tasks in VIKI's launcher instead.
            </p>
          }
          disabled={!writable}
          saving={busy}
        />
        <GrantLine
          label="Suggest destinations for my inbox"
          hint={t("decision_page.hint.inbox")}
          grant={inboxGrant}
          onGrant={saveGrant("decision.grant.inbox_triage")}
          limits={[
            {
              key: "decision.limit.inbox_triage",
              label: "Daily limit: inbox suggestion items",
              value: inboxLimit,
              today: `Today: ${inbox.today} of ${inbox.limit} inbox suggestion items`,
            },
          ]}
          onLimit={saveLimit}
          notes={notesOf(
            values["decision.watch.inbox"] === false && t("decision_page.do.dep.inbox"),
          )}
          more={
            <p className="dloop-hint">
              When your inbox has more than three captures, or one older than three days, and some
              have no suggested destination, VIKI asks Claude Code once, with read-only tools, where
              each could go, ten minutes after the newest one changed, so suggestions wait in Triage
              inbox. It sends your captures' opening text to Anthropic, as Ask VIKI to suggest does,
              and denies any permission that run asks for. Ask first offers Suggest destinations in
              VIKI's launcher instead.
            </p>
          }
          disabled={!writable}
          saving={busy}
        />
        <GrantLine
          label={t("decision_page.ideas.label")}
          hint={t("decision_page.ideas.hint")}
          limits={[
            {
              key: "decision.limit.idea",
              label: "Daily limit: idea runs",
              value: ideaLimit,
              today: t("decision_page.ideas.last"),
            },
          ]}
          onLimit={saveLimit}
          disabled={!writable}
          saving={busy}
        >
          <div className="dloop-switch-row">
            <span id={`${uid}-ideas`}>Ideas</span>
            <Switch
              checked={ideasOn}
              labelledBy={`${uid}-ideas`}
              disabled={disabled}
              onChange={(checked) => void savePatch({ "decision.ideas": checked })}
            />
          </div>
        </GrantLine>
        <GrantLine
          label={t("decision_page.upkeep.label")}
          hint={t("decision_page.upkeep.hint")}
          limits={[
            {
              key: "decision.limit.changes",
              label: "Daily limit: vault changes",
              value: changesLimit,
              today: `Today: ${page.changes.today} of ${page.changes.limit} vault changes`,
            },
          ]}
          onLimit={saveLimit}
          notes={notesOf(rulesOnly && t("decision_page.do.needs_model_links"), upkeepWatchNote)}
          disabled={!writable}
          saving={busy}
        />
      </div>
      <div className="dloop-subgroup">
        <h4 className="dloop-subhead">{t("decision_page.do.changes")}</h4>
        <p className="dloop-hint">{t("decision_page.do.changes_hint")}</p>
        <GrantLine
          label="Start chats to do work"
          hint={t("decision_page.hint.run")}
          grant={run}
          onGrant={saveGrant("decision.grant.run")}
          limits={[
            {
              key: "decision.limit.chats",
              label: "Daily limit: chats",
              value: chatsLimit,
              today: `Today: ${today.run} of ${limits.run} chats`,
            },
          ]}
          onLimit={saveLimit}
          notes={taskNotes}
          disabled={!writable}
          saving={busy}
        />
        <GrantLine
          label="Start Bots' work"
          hint={t("decision_page.hint.team")}
          grant={teamGrant}
          onGrant={saveGrant("decision.grant.team")}
          limits={[
            {
              key: "decision.limit.team",
              label: "Daily limit: Bot runs VIKI starts",
              value: teamLimit,
              today: `Today: ${team.today} of ${team.limit} Bot runs`,
            },
          ]}
          onLimit={saveLimit}
          more={
            <p className="dloop-hint">
              When one of your todo cards waits for a seat, VIKI starts that seat's one enabled,
              tested routine. Ask first offers Start in VIKI's launcher instead.
            </p>
          }
          disabled={!writable}
          saving={busy}
        >
          <div className="dloop-switch-row">
            <span id={`${uid}-handoffs`}>Let seats hand work to each other</span>
            <Switch
              checked={handoffs}
              labelledBy={`${uid}-handoffs`}
              disabled={disabled}
              onChange={(checked) => void savePatch({ "decision.team.handoffs": checked })}
            />
          </div>
          <p className="dloop-hint">{t("decision_page.handoffs.hint")}</p>
        </GrantLine>
        {checks !== null ? (
          <GrantLine
            label="Run my saved checks"
            hint={t("decision_page.hint.check")}
            grant={checkGrant}
            onGrant={saveGrant("decision.grant.check")}
            limits={[
              {
                key: "decision.limit.check",
                label: "Daily limit: new commits VIKI checks",
                value: checkLimit,
                today: `Today: ${checks.today} of ${checks.limit} new commits`,
              },
            ]}
            onLimit={saveLimit}
            more={
              <p className="dloop-hint">
                When a trusted project stays for ten minutes at a new commit that its saved checks
                have not run on, a pulled commit included, VIKI runs the saved checks you have run
                in that folder before, as Run in its Checks tab does, and reports whether they
                passed. Ask first offers Run checks in VIKI's launcher instead. Each check is your
                own command: it runs with your account's rights and can change files and use the
                network.
              </p>
            }
            disabled={!writable}
            saving={busy}
          />
        ) : null}
      </div>
      <div className="dloop-subgroup">
        <h4 className="dloop-subhead">{t("decision_page.do.safety")}</h4>
        <Choice
          label="Pause automatic starts at Claude plan usage"
          options={BRAKE_OPTIONS}
          value={brake}
          disabled={!writable}
          saving={busy}
          onChange={(value) => {
            // Choice greys out its own radios via `disabled` above, but jsdom still fires a
            // disabled radio's onChange on a synthetic click, so this guard stays as defence in
            // depth (GrantLine has the same guard).
            if (disabled) return;
            void savePatch({ "decision.plan_brake": value });
          }}
        />
        <p className="dloop-hint">{t("decision_page.brake.hint")}</p>
        {holding && page.missions.hold !== null ? (
          <p className="dloop-hint">
            {page.missions.hold.until === null
              ? "Holding VIKI's starts until Claude Code reports your plan use again."
              : `Holding VIKI's starts until ${formatT(Date.parse(page.missions.hold.until), nowMs)}.`}
          </p>
        ) : null}
        <p className="dloop-hint">
          Decision starts a Bot only through its enabled, tested routine, under Start Bots' work.
          Kanban can start waiting cards without one. Apart from the notice of a Bot whose delivery
          you turned on, VIKI does not message other chats or people or send to your phone.
        </p>
      </div>
      {error !== null ? (
        <p role="alert" className="dloop-error">
          {error}
        </p>
      ) : null}
    </DecisionRow>
  );
}

/** "How VIKI is doing": the 30-day feedback counts and links to browse them, the
 * weekly check's sample of what was held back last week (feedback-able unless already labelled),
 * and a way to report something VIKI never raised at all. Each part says whether it needs the
 * user, and the status chip counts the weekly check's unanswered rows. */
export interface HowRowProps extends DecisionRowsProps {
  onOpenData: (target: DataFocus["target"]) => void;
}

/** The stored reason is a rule name, never show an internal code as an explanation. */
function holdReason(row: HeldBackRow): string {
  switch (row.reason.replace(/^rules:/, "")) {
    case "inbox_below_nudge":
      return "The inbox was below the reminder threshold.";
    case "due_soon":
      return "No tasks were due that day or overdue.";
    case "routine_later":
      return "The next run was more than 12 hours away.";
    case "routines_paused":
      return "Routines were paused.";
    case "runs_working":
      return "No completed runs were ready to review.";
    case "needs_decision_model":
      return "This suggestion needed a Decision model review.";
    case "score":
      return "The model rated this below the threshold for a suggestion.";
    default:
      return row.why || row.context ? "" : "No further details were saved.";
  }
}

export function HowRow({
  page,
  writable,
  api,
  onRefresh,
  onOpenData,
  open: openProp,
  onToggle: onToggleProp,
}: HowRowProps) {
  const [open, toggle] = useRowOpen(false, openProp, onToggleProp);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reported, setReported] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  // The row just answered, until the page shows its answer in place of its buttons.
  const answered = useRef<string | null>(null);

  useEffect(() => {
    if (answered.current === null) return;
    const rows = page.held_back;
    const at = rows.findIndex((row) => row.episode_id === answered.current);
    if (rows[at]?.feedback === null) return;
    answered.current = null;
    // The focus went with the pressed button, unless the user has moved on meanwhile.
    if (document.activeElement !== document.body) return;
    const next = [...rows.slice(at + 1), ...rows].find((row) => row.feedback === null);
    const button = next
      ? listRef.current?.querySelector<HTMLElement>(`[data-episode="${next.episode_id}"] button`)
      : null;
    if (button) button.focus();
    else focusRowHeading("how");
  }, [page.held_back]);

  async function sendFeedback(episodeId: string, value: "right_to_hold" | "missed"): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await api.feedback({
        item_key: null,
        episode_id: episodeId,
        value,
        reason: null,
        source: "page",
      });
      answered.current = episodeId;
      onRefresh();
    } catch (err) {
      setError(failureLine(err, "Could not save your feedback. Try again.", onRefresh));
    } finally {
      setBusy(false);
    }
  }

  async function reportMiss(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await api.report("unwatched", "page");
      setReported(true);
      focusRowHeading("how"); // the button gives way to "Recorded."
      onRefresh();
    } catch (err) {
      if (unanswered(err)) onRefresh();
      // Each report counts, so a lost answer asks for no second one.
      setError(
        unanswered(err)
          ? t("decision_page.report_unanswered")
          : "Could not send that report. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  const counts = COUNT_ORDER.map(
    (key) => `${formatNumber(page.counts[key])} ${COUNT_WORDS[key]}`,
  ).join(" · ");
  // The weekly check's rows still waiting for an answer: the one thing this row asks for.
  const toCheck = page.held_back.filter((row) => row.feedback === null).length;

  return (
    <DecisionRow
      id="how"
      name="How VIKI is doing"
      description="Review last week’s skipped suggestions and tune future reminders."
      status={toCheck > 0 ? `${formatNumber(toCheck)} to check` : "Nothing to do now"}
      control={null}
      open={open}
      onToggle={toggle}
    >
      <h3>Weekly check</h3>
      <p className="dloop-hint">
        Would you have wanted a reminder at the time? Skip any you’re unsure about.
      </p>
      {page.held_back.length === 0 ? (
        <p>Nothing to check from last week. No action needed.</p>
      ) : toCheck === 0 ? (
        <p>All answered. No action needed until next week.</p>
      ) : null}
      {page.held_back.length === 0 ? null : (
        <ul className="dloop-weekly" ref={listRef}>
          {page.held_back.map((row: HeldBackRow) => (
            <li key={row.episode_id} data-episode={row.episode_id}>
              <time dateTime={row.created_at}>
                {localDate(row.created_at)} · {localClock(row.created_at)}
              </time>
              <strong>
                {row.why === ""
                  ? candidateLabel(row.candidate)
                  : `${candidateLabel(row.candidate)} — ${row.why}`}
              </strong>
              {row.context ? <p>{row.context}</p> : null}
              {holdReason(row) && holdReason(row) !== row.why && holdReason(row) !== row.context ? (
                <p className="dloop-hint">{holdReason(row)}</p>
              ) : null}
              {row.feedback === null ? (
                <div className="dloop-button-row">
                  <SavingButton
                    className="btn alt sm"
                    disabled={!writable}
                    saving={busy}
                    onClick={() => void sendFeedback(row.episode_id, "right_to_hold")}
                  >
                    Right to hold
                  </SavingButton>
                  <SavingButton
                    className="btn alt sm"
                    disabled={!writable}
                    saving={busy}
                    onClick={() => void sendFeedback(row.episode_id, "missed")}
                  >
                    Should have told me
                  </SavingButton>
                </div>
              ) : (
                <span className="chip">{`Your answer: ${FEEDBACK_WORDS[row.feedback]}`}</span>
              )}
            </li>
          ))}
        </ul>
      )}

      <h3>Something VIKI missed</h3>
      <p className="dloop-hint">
        Adds one missed reminder to your feedback. No content is recorded.
      </p>
      {reported ? (
        <p role="status">Recorded.</p>
      ) : (
        <SavingButton
          className="btn alt sm"
          disabled={!writable}
          saving={busy}
          onClick={() => void reportMiss()}
        >
          Report a missing suggestion
        </SavingButton>
      )}
      <h3>Last 30 days</h3>
      <p>{counts}</p>
      <div className="dloop-button-row">
        <button type="button" className="btn txt sm" onClick={() => onOpenData("answers")}>
          {t("decision_page.data.see_answers")}
        </button>
        <button type="button" className="btn txt sm" onClick={() => onOpenData("decisions")}>
          {t("decision_page.data.see_all")}
        </button>
      </div>
      {error !== null ? (
        <p role="alert" className="dloop-error">
          {error}
        </p>
      ) : null}
    </DecisionRow>
  );
}
