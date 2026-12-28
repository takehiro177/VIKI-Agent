/**
 * The Apply card: pending settings, routine, Bot or profile changes a chat's agent CLI asked the
 * window to make, awaiting Apply or Reject, and notices of the ones it made at once. The server's
 * list says which are under way and which failed, so a reload or a second window shows the same.
 * Lists on mount and polls every `pollMs` while the document is visible; a `not_found` from the
 * surface (it is gone) stops polling for good. Renders only its empty, unseen status line while
 * there is nothing pending and no decision error to dismiss.
 *
 * The chat wrote what it asks for, so the card shows all of it: a setting's current and new
 * value whole, a routine's whole prompt, each in a box of its own that scrolls past a few lines,
 * and every hidden or text-reordering character written out as its code (`visibleText.ts`).
 */
import {
  type ReactElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  type AgentChange,
  type AgentChangesApi,
  AgentChangesApiError,
  type AgentNotice,
  type ManageSummary,
  type RoutineAddedNotice,
  type RoutineEnableSummary,
  type ScheduleSummary,
  type SettingChangeSummary,
  type WorktreeChangeSummary,
  type WorktreeDoneSummary,
} from "../../clients/app/agentChangesApi";
import { type RoutinesApi, RoutinesApiError } from "../../clients/automation/routinesApi";
import { en, type Key } from "../../i18n";
import { t, tf } from "../../i18n/t";
import { DecisionNotes, DecisionText, useOverflowing } from "../Cards/DecisionText";
import { visibleLine, visibleText } from "../Cards/visibleText";
import { Loading } from "../Loading/Loading";
import "./Banners.css";

export interface AgentChangesProps {
  api: AgentChangesApi;
  /** The asking chat's display title; "" when the chat is not, or no longer, known. */
  titleOf: (sessionId: string) => string;
  /** Called when a poll's `seq` moves past the previous read, and right after a successful Apply. */
  onChanged: () => void;
  /** The routines client Pause and Remove on a routine notice use; without it a notice has only Dismiss. */
  routinesApi?: RoutinesApi;
  /** Called after Pause or Remove changed a routine, and with `onChanged`, so the Routines view
   * reads again. */
  onRoutinesChanged?: () => void;
  pollMs?: number;
}

const WEEKDAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

/** The weekday names a `kind: "weekly"` schedule's `days` names (ISO, 1 = Monday), collapsed to
 * "Weekdays" for the common Monday-Friday set. */
function dayList(days: readonly number[]): string {
  const sorted = [...new Set(days)]
    .filter((day) => Number.isInteger(day) && day >= 1 && day <= 7)
    .sort((a, b) => a - b);
  if (sorted.length === 5 && sorted.every((day, i) => day === i + 1)) return "Weekdays";
  return sorted.map((day) => WEEKDAY_NAMES[day - 1]).join(", ");
}

/** "Weekdays at 08:00, Asia/Tokyo" / "Daily at 07:30, UTC" / "Manual only". */
function scheduleText(schedule: ScheduleSummary): string {
  if (schedule.kind === "manual") return "Manual only";
  const at = schedule.times.length > 0 ? ` at ${schedule.times.join(", ")}` : "";
  const timezone = schedule.timezone ? `, ${schedule.timezone}` : "";
  const label =
    schedule.kind === "daily"
      ? "Daily"
      : schedule.kind === "monthly"
        ? `Monthly on day ${schedule.days.join(", ")}`
        : dayList(schedule.days) || "Weekly";
  return `${label}${at}${timezone}`;
}

/** The dates a schedule runs between, one line each, for those that are set. */
function dateLines({ start_date, end_date }: ScheduleSummary): string[] {
  return [
    ...(start_date
      ? [tf("shell.agent_changes.starts", { start_date: visibleLine(start_date) })]
      : []),
    ...(end_date ? [tf("shell.agent_changes.ends", { end_date: visibleLine(end_date) })] : []),
  ];
}

function ScheduleLines({ schedule }: { schedule: ScheduleSummary }): ReactElement {
  return (
    <>
      <p>{tf("shell.agent_changes.schedule", { when: scheduleText(schedule) })}</p>
      {dateLines(schedule).map((line) => (
        <p key={line}>{line}</p>
      ))}
    </>
  );
}

/** The one sentence for a change, worded by its kind and, for a setting, whether it resets. A
 * one-line surface: each hidden character is written out as its code, so a bidi control in a
 * name cannot reorder the sentence around it. */
function changeText(change: AgentChange, titleOf: (sessionId: string) => string): string {
  if (change.kind === "manage")
    return tf(`shell.agent_changes.ask_${change.summary.action}`, {
      title: visibleLine(titleOf(change.session_id) || "Untitled chat"),
      name: visibleLine(change.summary.name),
    });
  if (change.kind === "worktree_done")
    return tf("shell.agent_changes.worktree_done", { name: visibleLine(change.summary.name) });
  if (change.kind === "worktree_change")
    return tf(
      change.summary.action === "update"
        ? `shell.agent_changes.worktree_update_${change.summary.source ?? "base"}`
        : `shell.agent_changes.worktree_${change.summary.action}`,
      { name: visibleLine(change.summary.name) },
    );
  const title = visibleLine(titleOf(change.session_id) || "Untitled chat");
  if (change.kind === "routine_enable")
    return tf("shell.agent_changes.routine", { title, name: visibleLine(change.summary.name) });
  return tf(change.summary.reset ? "shell.agent_changes.reset" : "shell.agent_changes.change", {
    title,
    key: visibleLine(change.summary.key),
  });
}

/** One value the chat wrote, whole, under its label: a box that scrolls past a few lines so the
 * card stays short, with a tab stop so the keyboard can scroll it, each hidden character's code
 * marked (DecisionText), and the lines that say there were such characters or more to scroll. */
function ValueBox({ label, text }: { label: string; text: string }): ReactElement {
  const box = useRef<HTMLPreElement>(null);
  const overflowing = useOverflowing(box);
  const notes = useId();
  const { hidden } = visibleText(text);
  return (
    <>
      <p>{label}</p>
      {/* biome-ignore lint/a11y/useSemanticElements: preformatted text, named as one group */}
      <pre
        ref={box}
        className="agent-changes-value"
        role="group"
        aria-label={label}
        aria-describedby={hidden || overflowing ? notes : undefined}
        // The box scrolls, so it needs a tab stop to reach and scroll by keyboard.
        // biome-ignore lint/a11y/noNoninteractiveTabindex: see above
        tabIndex={0}
      >
        <DecisionText text={text} />
      </pre>
      <DecisionNotes id={notes} hidden={hidden} overflowing={overflowing} />
    </>
  );
}

/** A setting's value as JSON, so a string reads apart from a number, `true` or `null`. */
function jsonText(value: unknown): string {
  return JSON.stringify(value) ?? "null";
}

/** A setting's current value (for a reset, the value it discards) and, unless it resets, the
 * value Apply stores. */
function settingDetail(summary: SettingChangeSummary): ReactElement {
  return (
    <div className="agent-changes-detail">
      <ValueBox
        label={t(summary.reset ? "shell.agent_changes.discards" : "shell.agent_changes.from")}
        text={jsonText(summary.from)}
      />
      {summary.reset ? null : (
        <ValueBox label={t("shell.agent_changes.to")} text={jsonText(summary.to)} />
      )}
    </div>
  );
}

/** A worktree_done hold: project, branch and folder as text, then what Apply does. */
function worktreeDetail(summary: WorktreeDoneSummary): ReactElement {
  return (
    <div className="agent-changes-detail">
      <p>{tf("shell.agent_changes.worktree_project", { value: visibleLine(summary.project) })}</p>
      <p>{tf("shell.agent_changes.worktree_branch", { value: visibleLine(summary.branch) })}</p>
      <p>{tf("shell.agent_changes.worktree_folder", { value: visibleLine(summary.path) })}</p>
      <p>{t("shell.agent_changes.worktree_note")}</p>
    </div>
  );
}

/** What a remove hold says about git-ignored files: nothing for none, a count, or "not checked" for
 * a missing, "unknown" or odd value. The count is digits only, so it is shown as text. */
function ignoredLine(ignored: string | undefined): ReactElement | null {
  if (ignored === "" || ignored === "0") return null;
  return (
    <p>
      {ignored === "1"
        ? t("shell.agent_changes.worktree_ignored_one")
        : ignored && /^[1-9][0-9]{0,8}$/.test(ignored)
          ? tf("shell.agent_changes.worktree_ignored", { count: ignored })
          : t("shell.agent_changes.worktree_ignored_unknown")}
    </p>
  );
}

/** Why a held setup waits; a reason this build does not know is shown as plain text. */
function setupReason(reason: string): string {
  if (reason === "chat_made" || reason === "restored")
    return t(`shell.agent_changes.worktree_setup_${reason}`);
  return visibleLine(reason);
}

/** A worktree_change hold: project, branch and folder as text, then what Apply does. */
function worktreeChangeDetail(summary: WorktreeChangeSummary): ReactElement {
  return (
    <div className="agent-changes-detail">
      {summary.action === "setup" && (
        <>
          <p>
            {tf("shell.agent_changes.worktree_check", { value: visibleLine(summary.check ?? "") })}
          </p>
          <p>
            {tf("shell.agent_changes.worktree_start", {
              value: visibleLine((summary.start ?? "").slice(0, 12)),
            })}
          </p>
        </>
      )}
      <p>{tf("shell.agent_changes.worktree_project", { value: visibleLine(summary.project) })}</p>
      <p>{tf("shell.agent_changes.worktree_branch", { value: visibleLine(summary.branch) })}</p>
      <p>{tf("shell.agent_changes.worktree_folder", { value: visibleLine(summary.path) })}</p>
      {summary.action === "setup" && summary.reason !== undefined && (
        <p>{setupReason(summary.reason)}</p>
      )}
      <p>{t(`shell.agent_changes.worktree_${summary.action}_note`)}</p>
      {summary.action === "remove" && ignoredLine(summary.ignored)}
    </div>
  );
}

/** The schedule, profile, workspace and whole prompt below a routine_enable card's
 * sentence, each shown only when the server's summary carries it -- an older server, or a
 * malformed field (`agentChangesApi.ts`'s `parseChange` already dropped it), falls back to no
 * extra line rather than throwing. Null when none of the four parsed. */
function routineDetail(summary: RoutineEnableSummary): ReactElement | null {
  const { schedule, profile, workspace, cards_seat, prompt } = summary;
  if (!schedule && !profile && !workspace && !cards_seat && prompt === undefined) return null;
  return (
    <div className="agent-changes-detail">
      {schedule ? <ScheduleLines schedule={schedule} /> : null}
      {profile ? (
        <p>{tf("shell.agent_changes.profile", { name: visibleLine(profile.name) })}</p>
      ) : null}
      {workspace ? (
        <p>{tf("shell.agent_changes.workspace", { name: visibleLine(workspace.name) })}</p>
      ) : null}
      {cards_seat ? (
        <p>{tf("shell.agent_changes.takes_cards", { seat: visibleLine(cards_seat) })}</p>
      ) : null}
      {prompt !== undefined ? (
        <ValueBox label={t("shell.agent_changes.prompt")} text={prompt} />
      ) : null}
    </div>
  );
}

function noticeDetail(summary: RoutineAddedNotice["summary"]): ReactElement {
  return (
    <div className="agent-changes-detail">
      <ScheduleLines schedule={summary.schedule} />
      <p>{tf("shell.agent_changes.profile", { name: visibleLine(summary.profile.name) })}</p>
      <p>{tf("shell.agent_changes.workspace", { name: visibleLine(summary.workspace.name) })}</p>
      {summary.runs_as_bot ? <p>{t("shell.agent_changes.runs_as_bot")}</p> : null}
      {summary.cards_seat ? (
        <p>{tf("shell.agent_changes.takes_cards", { seat: visibleLine(summary.cards_seat) })}</p>
      ) : null}
      <ValueBox label={t("shell.agent_changes.prompt")} text={summary.prompt} />
    </div>
  );
}

/** The server's own refusal, with its words; false when no answer, or none we can read, came. */
function refused(error: unknown): error is AgentChangesApiError {
  return error instanceof AgentChangesApiError && !!error.message && error.message !== error.code;
}

function failureText(
  error: unknown,
  fallback:
    | "shell.agent_changes.failed"
    | "shell.agent_changes.unread" = "shell.agent_changes.failed",
): string {
  if (error instanceof RoutinesApiError) {
    const key = `routines.error.${error.code}`;
    if (Object.hasOwn(en, key)) return t(key as Key);
  }
  return refused(error) ? error.message : t(fallback);
}

/** What is left of a change that ended without being applied: its sentence, why, and Dismiss. */
function EndedCard({
  label,
  message,
  notApplied,
  busy = false,
  onDismiss,
}: {
  label: string;
  message: string;
  notApplied: boolean;
  busy?: boolean;
  onDismiss: () => void;
}): ReactElement {
  const words = t("shell.agent_changes.not_applied");
  return (
    <div className="readiness-banner agent-changes-card" tabIndex={-1}>
      <span>{label}</span>
      {notApplied && message !== words ? <p>{words}</p> : null}
      <p role="alert">{message}</p>
      <button type="button" className="btn alt sm" disabled={busy} onClick={onDismiss}>
        {t("shell.agent_changes.dismiss")}
      </button>
    </div>
  );
}

function without(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  return new Set([...ids].filter((other) => other !== id));
}

interface CardFailure {
  label: string;
  message: string;
  apply: boolean;
}

const SCHEDULE_KEYS = new Set([
  "kind",
  "times",
  "days",
  "timezone",
  "start_date",
  "end_date",
  "catch_up",
]);

/** A schedule as the sentence the other cards use, plus its start and end dates when set; null for
 * anything else, including a schedule with a key this build does not know, which shows as JSON. */
function scheduleValue(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const { kind, times, days, timezone, start_date, end_date } = row;
  if (
    !Object.keys(row).every((key) => SCHEDULE_KEYS.has(key)) ||
    (kind !== "manual" && kind !== "daily" && kind !== "weekly" && kind !== "monthly") ||
    !Array.isArray(times) ||
    !Array.isArray(days) ||
    !(timezone === null || typeof timezone === "string")
  )
    return null;
  const schedule: ScheduleSummary = {
    kind,
    times,
    days,
    timezone,
    ...(typeof start_date === "string" ? { start_date } : {}),
    ...(typeof end_date === "string" ? { end_date } : {}),
  };
  return [scheduleText(schedule), ...dateLines(schedule)].join("\n");
}

/** A changed value as the owner reads it: text as it is, anything structured as whole JSON. */
function fieldValue(field: string, value: unknown): string {
  if (value === null) return t("shell.agent_changes.unset");
  if (typeof value === "string") return value;
  return (field === "schedule" ? scheduleValue(value) : null) ?? JSON.stringify(value, null, 2);
}

const FIELDS = [
  "name",
  "purpose",
  "prompt",
  "schedule",
  "deadline_minutes",
  "run_only_if",
  "on_confirmation",
  "accent",
  "shape",
  "instructions",
  "model",
  "effort",
  "permission_mode",
  "mcp",
] as const;

/** A held or made routine, Bot or profile change: what Apply does, the facts, then every value. */
function manageDetail(summary: ManageSummary): ReactElement {
  return (
    <div className="agent-changes-detail">
      <p>{t(`shell.agent_changes.note_${summary.action}`)}</p>
      {summary.facts.map((fact) => (
        <p key={fact.label}>
          {tf(`shell.agent_changes.fact_${fact.label}`, { value: visibleLine(fact.value) })}
        </p>
      ))}
      {summary.changes.map(({ field, from, to }) => {
        const known = FIELDS.find((name) => name === field);
        const label = known ? t(`shell.agent_changes.field_${known}`) : visibleLine(field);
        return from === null ? (
          <ValueBox key={field} label={label} text={fieldValue(field, to)} />
        ) : (
          <div key={field}>
            <ValueBox
              label={tf("shell.agent_changes.field_current", { field: label })}
              text={fieldValue(field, from)}
            />
            <ValueBox
              label={tf("shell.agent_changes.field_new", { field: label })}
              text={fieldValue(field, to)}
            />
          </div>
        );
      })}
    </div>
  );
}

function noticeText(notice: AgentNotice, titleOf: AgentChangesProps["titleOf"]): string {
  const title = visibleLine(titleOf(notice.session_id) || "Untitled chat");
  const name = visibleLine(notice.summary.name);
  if (notice.kind === "managed")
    return tf(`shell.agent_changes.done_${notice.summary.action}`, { title, name });
  if (notice.kind === "bot_added")
    return tf("shell.agent_changes.done_bot_create", { title, name });
  return tf("shell.agent_changes.routine_added", { title, name });
}

/** The routine a notice can pause; undefined when it is about none. */
function routineOf(notice: AgentNotice): string | undefined {
  return notice.kind === "bot_added" ? undefined : notice.summary.routine_id;
}

export function AgentChanges({
  api,
  titleOf,
  onChanged,
  routinesApi,
  onRoutinesChanged,
  pollMs = 2000,
}: AgentChangesProps): ReactElement {
  const [changes, setChanges] = useState<readonly AgentChange[]>([]);
  const [notices, setNotices] = useState<readonly AgentNotice[]>([]);
  const [pausedIds, setPausedIds] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [listError, setListError] = useState<string | null>(null);
  const [failures, setFailures] = useState<ReadonlyMap<string, CardFailure>>(new Map());
  const [stopped, setStopped] = useState(false);
  const [visible, setVisible] = useState(() => !document.hidden);
  // The seq from the previous successful read; only a change from THAT (not the absence of one,
  // the first read) is worth telling the caller about.
  const lastSeq = useRef<number | null>(null);
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const onRoutinesChangedRef = useRef(onRoutinesChanged);
  onRoutinesChangedRef.current = onRoutinesChanged;
  // One AbortController for this component's whole lifetime, shared by the mount read and every
  // poll tick below, so a request still in flight when the component unmounts resolves into
  // nothing rather than setting state after that.
  const abortRef = useRef<AbortController | null>(null);
  // Reads and decisions, numbered as they happen. A read older than the last one shown, or than
  // the last decision, still holds the card that decision took away.
  const step = useRef(0);
  const shown = useRef(0);
  // Applies whose answer never came, by id with their sentence: the next read says how they stand.
  const unanswered = useRef(new Map<string, string>());
  // Rejects, dismisses and removes whose answer never came: a card gone from the next read was
  // answered after all.
  const unansweredEnds = useRef(new Set<string>());
  // The `seq` of the last read that listed a change as under way. A finished apply raises `seq`, and
  // a restarted server starts it again from 0, so a higher one with the change gone means applied.
  const workingAt = useRef(new Map<string, number>());
  const pausedRef = useRef(pausedIds);
  pausedRef.current = pausedIds;
  const routinesRef = useRef(routinesApi);
  routinesRef.current = routinesApi;
  const region = useRef<HTMLElement>(null);
  const status = useRef<HTMLParagraphElement>(null);
  // The card that holds the keyboard focus while its button works, and its place among the cards.
  const leaving = useRef<{ card: Element; index: number } | null>(null);

  // "Paused" goes once the owner turned the routine on again elsewhere.
  const recheckPaused = useCallback(async (notice: AgentNotice, signal?: AbortSignal) => {
    const routineId = routineOf(notice);
    if (routineId === undefined || !pausedRef.current.has(notice.change_id)) return;
    const routine = await routinesRef.current?.get(routineId).catch(() => null);
    if (signal?.aborted || routine?.state !== "enabled") return;
    setPausedIds((current) => without(current, notice.change_id));
  }, []);

  const settle = useCallback(
    (listed: readonly AgentChange[], seq: number, made: readonly AgentNotice[] = []) => {
      for (const change of listed)
        if (change.state === "applying") workingAt.current.set(change.change_id, seq);
      for (const [id, label] of unanswered.current) {
        const change = listed.find((item) => item.change_id === id);
        if (change?.state === "applying") continue;
        unanswered.current.delete(id);
        setPending((current) => without(current, id));
        const applied = !change && seq > (workingAt.current.get(id) ?? Number.POSITIVE_INFINITY);
        if (applied || change?.state === "failed") continue;
        const message = t(
          change ? "shell.agent_changes.still_waiting" : "shell.agent_changes.unknown",
        );
        setFailures((current) => new Map(current).set(id, { label, message, apply: false }));
      }
      // The listed result replaces the one this window got as its own answer.
      const told = new Set(listed.filter((item) => item.state).map((item) => item.change_id));
      for (const id of unansweredEnds.current)
        if (![...listed, ...made].some((item) => item.change_id === id)) told.add(id);
      unansweredEnds.current.clear();
      setFailures((current) =>
        [...current.keys()].some((id) => told.has(id))
          ? new Map([...current].filter(([id]) => !told.has(id)))
          : current,
      );
    },
    [],
  );

  const list = useCallback(
    async (signal?: AbortSignal) => {
      const read = ++step.current;
      try {
        const result = await api.list(signal);
        if (signal?.aborted || read < shown.current) return;
        shown.current = read;
        setChanges(result.changes);
        // An older server (or a test double) sends no notices.
        const made = result.notices ?? [];
        settle(result.changes, result.seq, made);
        setNotices(made);
        for (const notice of made) void recheckPaused(notice, signal);
        setListError(null);
        if (lastSeq.current !== null && lastSeq.current !== result.seq) {
          onChangedRef.current();
          onRoutinesChangedRef.current?.();
        }
        lastSeq.current = result.seq;
      } catch (err) {
        if (signal?.aborted || read < shown.current) return;
        if (err instanceof AgentChangesApiError && err.code === "not_found") {
          setStopped(true);
          setChanges([]);
          settle([], 0);
          setNotices([]);
          setListError(null);
          return;
        }
        setListError(failureText(err, "shell.agent_changes.unread"));
      }
    },
    [api, recheckPaused, settle],
  );

  // A card that leaves takes the focused button with it: the next card gets the focus, or with
  // none left the status line, unless the user has moved on.
  useLayoutEffect(() => {
    const left = leaving.current;
    if (!left || left.card.isConnected) return;
    leaving.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const cards = region.current?.querySelectorAll<HTMLElement>(".agent-changes-card") ?? [];
    (cards[Math.min(left.index, cards.length - 1)] ?? status.current)?.focus();
  });

  // Mount: one read regardless of visibility, on the controller every later poll tick reuses.
  useEffect(() => {
    const controller = new AbortController();
    abortRef.current = controller;
    void list(controller.signal);
    return () => {
      controller.abort();
      abortRef.current = null;
    };
  }, [list]);

  useEffect(() => {
    const onVisibility = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // The poll: only while visible, and never again once a not_found has stopped it for good.
  useEffect(() => {
    if (!visible || stopped) return;
    const id = setInterval(() => void list(abortRef.current?.signal), pollMs);
    return () => clearInterval(id);
  }, [visible, stopped, pollMs, list]);

  function clearFailure(id: string): void {
    setFailures((current) => {
      if (!current.has(id)) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }

  async function onCard(
    card: AgentChange | AgentNotice,
    run: () => Promise<void>,
    decision: "apply" | "reject" | "dismiss" | null = null,
  ): Promise<void> {
    const apply = decision === "apply";
    const id = card.change_id;
    clearFailure(id);
    const focused = document.activeElement?.closest(".agent-changes-card");
    const cards = [...(region.current?.querySelectorAll(".agent-changes-card") ?? [])];
    leaving.current = focused ? { card: focused, index: cards.indexOf(focused) } : null;
    setPending((current) => new Set(current).add(id));
    try {
      await run();
    } catch (err) {
      const label =
        card.kind === "routine_added" || card.kind === "bot_added" || card.kind === "managed"
          ? noticeText(card, titleOf)
          : changeText(card, titleOf);
      if (apply && !refused(err)) {
        // The server may still be at work. Only a read that starts from here on can tell.
        unanswered.current.set(id, label);
        shown.current = ++step.current;
        if (abortRef.current) void list(abortRef.current.signal);
        return;
      }
      const message = failureText(err);
      // Another window may have successfully applied the change already.
      const decided = err instanceof AgentChangesApiError && err.code === "not_pending";
      setFailures((current) =>
        new Map(current).set(id, { label, message, apply: apply && !decided }),
      );
      if (decision !== null && !refused(err)) {
        unansweredEnds.current.add(id);
        shown.current = ++step.current;
        if (abortRef.current) void list(abortRef.current.signal);
      }
    } finally {
      if (!unanswered.current.has(id)) setPending((current) => without(current, id));
    }
  }

  function decide(change: AgentChange, decision: "apply" | "reject"): Promise<void> {
    return onCard(
      change,
      async () => {
        const { state } = await api.decide(change.change_id, decision);
        if (state !== (decision === "apply" ? "applied" : "rejected"))
          throw new AgentChangesApiError("failed", t("shell.agent_changes.not_applied"));
        shown.current = ++step.current;
        setChanges((current) => current.filter((item) => item.change_id !== change.change_id));
        if (decision === "apply") {
          onChangedRef.current();
          onRoutinesChangedRef.current?.();
        }
      },
      decision,
    );
  }

  async function dismissFailed(change: AgentChange): Promise<void> {
    await api.decide(change.change_id, "dismiss");
    shown.current = ++step.current;
    setChanges((current) => current.filter((item) => item.change_id !== change.change_id));
  }

  async function dismiss(notice: AgentNotice): Promise<void> {
    await api.decide(notice.change_id, "dismiss");
    shown.current = ++step.current;
    setNotices((current) => current.filter((item) => item.change_id !== notice.change_id));
  }

  // Pause: stop the chat first, so it cannot enable the routine between our read and our pause;
  // then, if the routines client is here, turn the routine off when it is on. Only a read that
  // finds it off, or a successful pause, counts as fully paused; a failure throws with the stop
  // already sent, and a retry sends it again (idempotent).
  async function pause(notice: AgentNotice, routineId: string): Promise<void> {
    await api.decide(notice.change_id, "stop");
    // Shown until the next read, which says whether the stop still holds.
    shown.current = ++step.current;
    setNotices((current) =>
      current.map((item) =>
        item.change_id === notice.change_id ? { ...item, stopped: true } : item,
      ),
    );
    if (!routinesApi) return;
    const routine = await routinesApi.get(routineId);
    if (routine.state === "enabled") {
      await routinesApi.setState(routineId, "pause", crypto.randomUUID(), routine.state_revision);
      onRoutinesChangedRef.current?.();
    }
    setPausedIds((current) => new Set(current).add(notice.change_id));
  }

  async function remove(notice: RoutineAddedNotice, routines: RoutinesApi): Promise<void> {
    const routine = await routines.get(notice.summary.routine_id);
    // Archived from Routines already: nothing to archive, only the notice to dismiss.
    if (routine.state !== "archived") {
      await routines.setState(
        notice.summary.routine_id,
        "archive",
        crypto.randomUUID(),
        routine.state_revision,
      );
      onRoutinesChangedRef.current?.();
    }
    await dismiss(notice);
  }

  // The live region is the count alone: the values below run to a whole prompt, too long to have
  // read out each time a change arrives. It stays mounted, empty, while nothing waits, since many
  // screen readers skip text in a live region inserted along with it. Each card reads sentence,
  // values, then Apply and Reject, so the keyboard and a screen reader reach the values before the
  // buttons that decide them.
  const undecided = changes.filter((change) => !change.state).length;
  const waitingChanges =
    undecided === 0
      ? ""
      : undecided === 1
        ? t("shell.agent_changes.waiting_one")
        : tf("shell.agent_changes.waiting_other", { count: undecided });
  const kind = notices.every((notice) => notice.kind === "routine_added") ? "added" : "made";
  const madeChanges =
    notices.length === 0
      ? ""
      : notices.length === 1
        ? t(`shell.agent_changes.${kind}_one`)
        : tf(`shell.agent_changes.${kind}_other`, { count: notices.length });
  const waiting = [waitingChanges, madeChanges].filter(Boolean).join(" ");
  const listed = new Set([...changes, ...notices].map((item) => item.change_id));
  return (
    <>
      <p ref={status} className="sr-only" role="status" tabIndex={-1}>
        {waiting}
      </p>
      {listed.size === 0 && failures.size === 0 ? null : (
        <section ref={region} aria-label={t("shell.agent_changes.region")}>
          {changes.map((change) => {
            const busy = pending.has(change.change_id) || change.state === "applying";
            const failure = failures.get(change.change_id);
            // Its own key: the working card then counts as gone, and the focus moves to this one.
            if (change.state === "failed")
              return (
                <EndedCard
                  key={`${change.change_id}-ended`}
                  label={changeText(change, titleOf)}
                  message={failure?.message || change.error || t("shell.agent_changes.not_applied")}
                  notApplied
                  busy={busy}
                  onDismiss={() => void onCard(change, () => dismissFailed(change), "dismiss")}
                />
              );
            return (
              <div
                key={change.change_id}
                className="readiness-banner agent-changes-card"
                tabIndex={-1}
              >
                <span>{changeText(change, titleOf)}</span>
                {change.kind === "manage"
                  ? manageDetail(change.summary)
                  : change.kind === "worktree_done"
                    ? worktreeDetail(change.summary)
                    : change.kind === "worktree_change"
                      ? worktreeChangeDetail(change.summary)
                      : change.kind === "routine_enable"
                        ? routineDetail(change.summary)
                        : settingDetail(change.summary)}
                {failure ? <p role="alert">{failure.message}</p> : null}
                {busy ? <Loading>{t("shell.agent_changes.working")}</Loading> : null}
                <div className="chat-only-banner-actions">
                  <button
                    type="button"
                    className="btn go sm"
                    disabled={busy}
                    onClick={() => void decide(change, "apply")}
                  >
                    {t("common.button.apply")}
                  </button>
                  <button
                    type="button"
                    className="btn alt sm"
                    disabled={busy}
                    onClick={() => void decide(change, "reject")}
                  >
                    {t("common.button.reject")}
                  </button>
                </div>
              </div>
            );
          })}
          {notices.map((notice) => {
            const busy = pending.has(notice.change_id);
            const failure = failures.get(notice.change_id);
            const paused = pausedIds.has(notice.change_id);
            const { stopped } = notice;
            const routineId = routineOf(notice);
            return (
              <div
                key={notice.change_id}
                className="readiness-banner agent-changes-card"
                tabIndex={-1}
              >
                <span>{noticeText(notice, titleOf)}</span>
                {notice.kind === "routine_added" ? (
                  noticeDetail(notice.summary)
                ) : notice.kind === "managed" ? (
                  manageDetail(notice.summary)
                ) : (
                  <div className="agent-changes-detail">
                    <p>{t("shell.agent_changes.note_bot_create")}</p>
                  </div>
                )}
                {failure ? <p role="alert">{failure.message}</p> : null}
                {paused ? (
                  <p>{t("shell.agent_changes.paused")}</p>
                ) : stopped ? (
                  <p>{t("shell.agent_changes.stopped")}</p>
                ) : null}
                <div className="chat-only-banner-actions">
                  {paused || routineId === undefined ? null : (
                    <button
                      type="button"
                      className="btn alt sm"
                      disabled={busy}
                      onClick={() => void onCard(notice, () => pause(notice, routineId))}
                    >
                      {t("shell.agent_changes.pause")}
                    </button>
                  )}
                  {/* Remove archives: only for a routine the chat itself added. */}
                  {routinesApi && notice.kind === "routine_added" ? (
                    <button
                      type="button"
                      className="btn alt sm"
                      disabled={busy}
                      onClick={() =>
                        void onCard(notice, () => remove(notice, routinesApi), "dismiss")
                      }
                    >
                      {t("shell.agent_changes.remove")}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="btn alt sm"
                    disabled={busy}
                    onClick={() => void onCard(notice, () => dismiss(notice), "dismiss")}
                  >
                    {t("shell.agent_changes.dismiss")}
                  </button>
                </div>
              </div>
            );
          })}
          {[...failures].map(([id, failure]) =>
            listed.has(id) ? null : (
              <EndedCard
                key={id}
                label={failure.label}
                message={failure.message}
                notApplied={failure.apply}
                onDismiss={() => clearFailure(id)}
              />
            ),
          )}
          {listError !== null ? <p role="alert">{listError}</p> : null}
        </section>
      )}
    </>
  );
}
