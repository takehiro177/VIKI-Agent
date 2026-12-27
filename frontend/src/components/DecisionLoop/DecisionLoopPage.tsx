/**
 * The Decision page's How VIKI decides tab (DecisionPage.tsx draws the page's head and tabs): the
 * Proactive VIKI card, the How VIKI works strip and the rows in five groups, over the row kit
 * (`DecisionRow.tsx`). This file owns only assembly and `page`'s
 * own fetch/refresh cycle; every row's own fields, controls and copy live in its own file
 * (`rows/*.tsx`).
 *
 * Loading: `api.page()` runs on mount, when a setting the card shows or `reads` changes, when a
 * pause or focus runs out, when the window comes back into view, and after every row's
 * `onRefresh` (all through the same `load`), since a change a row made through `patch` or `api`
 * changes a fact only the page's own view carries (`patch` and the per-item API calls answer
 * their own changed document, never the Decision page view). Each load cancels the preceding one,
 * so only the newest answer shows. A restarted effect needs a fresh signal even when React
 * preserves the component's refs.
 *
 * States: loading (`page` not yet fetched) shows the loading kit; a failed first fetch shows
 * "Decision is unavailable right now." with Retry, which calls `load` again. A later failed fetch
 * keeps the rows, and what is typed in them, under that line.
 * Otherwise the page shows one read-only notice while settings cannot change
 * (the rows carry none), the card, the strip and the groups. The card and the strip are not rows:
 * they have no disclosure and no entry in the open record.
 *
 * Open state: one record, keyed by row id, every row closed by default. `openRow` (the
 * launcher's "Open Decision" and later deep links) opens a row id and scrolls its heading into
 * view once the rows exist, again for every new object passed. So "proactive", the card's id,
 * scrolls to the card and opens nothing.
 * A How VIKI works button does the same through `jumpTo`, and also moves focus to the row's
 * disclosure. How VIKI is doing links open Data and focus its selected heading. Scrolling is skipped in jsdom (`scrollIntoView` is undefined there, the same
 * optional-chained call `DataView.tsx` and `FileView.tsx` already use).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { DecisionLoopApi, ItemAction, PageView } from "../../clients/decisionLoop/types";
import { t } from "../../i18n/t";
import { documentVisibility } from "../../state/visibility";
import { Loading } from "../Loading/Loading";
import "./DecisionLoopPage.css";
import { focusRowHeading } from "./DecisionRow";
import { HowItWorks } from "./HowItWorks";
import { type DataFocus, DataRow } from "./rows/DataRows";
import { DoRow, HowRow } from "./rows/DoingRows";
import { LearningRow } from "./rows/LearningRows";
import { ProactiveCard } from "./rows/ProactiveCard";
import { ReachRow, WatchRow } from "./rows/ReachRows";
import { SavedRow } from "./rows/SavedRows";
import { SeesRow } from "./rows/SeesRow";
import { ModelRow, PrivacyRow } from "./rows/SetupRows";

export interface DecisionLoopPageProps {
  api: DecisionLoopApi;
  values: Readonly<Record<string, unknown>>;
  writable: boolean;
  patch: (changes: Record<string, unknown>) => Promise<unknown>;
  onOpenUrl: (url: string) => void;
  onOpenContext: () => void;
  onOpenChat: (sessionId: string) => void;
  /** Opens and scrolls to one row: the launcher's "Open Decision" and deep links. A new object
   * asks again, for the same row too. */
  openRow?: Readonly<{ row: string }>;
  /** A counter: a new number reads the page again, as after work the launcher started. */
  reads?: number;
  /** A chat line's title in What VIKI sees; the line's own title when left out. */
  chatTitle?: (id: string) => string;
  /** Opens what a What VIKI sees line points at, other than a chat; answers why it could not. */
  onOpenAction?: (action: ItemAction) => string | null;
}

/** Every row in page order (Learning sits between How VIKI is doing and Data); also this page's
 * `open` record's keys. */
const ROW_IDS = [
  "watch",
  "sees",
  "model",
  "privacy",
  "reach",
  "do",
  "saved",
  "how",
  "learning",
  "data",
] as const;
type RowId = (typeof ROW_IDS)[number];

function isRowId(value: string): value is RowId {
  return (ROW_IDS as readonly string[]).includes(value);
}

function defaultOpen(): Record<RowId, boolean> {
  return {
    watch: false,
    sees: false,
    model: false,
    privacy: false,
    reach: false,
    do: false,
    saved: false,
    how: false,
    learning: false,
    data: false,
  };
}

/** A group's title: its step number (decoration, so hidden from the accessible name), if any,
 * then its name. */
function GroupTitle({ id, step, children }: { id: string; step?: number; children: string }) {
  return (
    <h2 className="dloop-group-title" id={id}>
      {step === undefined ? null : (
        <span className="dloop-step-no" aria-hidden="true">
          {step}
        </span>
      )}
      {children}
    </h2>
  );
}

export function DecisionLoopPage({
  api,
  values,
  writable,
  patch,
  onOpenUrl,
  onOpenContext,
  onOpenChat,
  openRow,
  reads,
  chatTitle,
  onOpenAction,
}: DecisionLoopPageProps) {
  const [page, setPage] = useState<PageView | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<Record<RowId, boolean>>(() => {
    const initial = defaultOpen();
    if (openRow && isRowId(openRow.row)) initial[openRow.row] = true;
    return initial;
  });
  const [dataFocus, setDataFocus] = useState<DataFocus | undefined>();
  const controllerRef = useRef<AbortController | null>(null);

  const load = useCallback(() => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    const { signal } = controller;
    setFailed(false);
    api.page(signal).then(
      (next) => {
        if (!signal.aborted) setPage(next);
      },
      () => {
        if (!signal.aborted) setFailed(true);
      },
    );
  }, [api]);

  /** Shows the page a row's own call answered; a load still in flight is dropped as older. */
  const showPage = useCallback((next: PageView) => {
    controllerRef.current?.abort();
    setPage(next);
    setFailed(false);
  }, []);

  // The launcher writes these too, so a change to one reads the page again.
  const enabled = values["decision.enabled"];
  const pausedUntil = values["decision.paused_until"];
  const focusUntil = values["decision.focus_until"];
  // biome-ignore lint/correctness/useExhaustiveDependencies: a changed setting or count is what reads again.
  useEffect(() => {
    load();
    return () => controllerRef.current?.abort();
  }, [load, enabled, pausedUntil, focusUntil, reads]);

  useEffect(
    () =>
      documentVisibility.onChange(() => {
        if (!documentVisibility.hidden()) load();
      }),
    [load],
  );

  useEffect(() => {
    const now = Date.now();
    const ends = [page?.paused_until, page?.focus_until]
      .map((stamp) => Date.parse(stamp ?? ""))
      .filter((at) => at > now);
    if (ends.length === 0) return;
    // A second late, so the server's clock is past the stamp as well.
    const timer = setTimeout(load, Math.min(...ends) - now + 1000);
    return () => clearTimeout(timer);
  }, [page?.paused_until, page?.focus_until, load]);

  function toggleRow(id: RowId): void {
    setOpen((current) => ({ ...current, [id]: !current[id] }));
  }

  useEffect(() => {
    if (!openRow) return;
    const { row } = openRow;
    if (!isRowId(row)) return;
    setOpen((current) => (current[row] ? current : { ...current, [row]: true }));
  }, [openRow]);

  function jumpTo(row: RowId): void {
    setOpen((current) => (current[row] ? current : { ...current, [row]: true }));
    document.getElementById(`${row}-heading`)?.scrollIntoView?.({ block: "start" });
    focusRowHeading(row);
  }

  function openData(target: DataFocus["target"]): void {
    setOpen((current) => (current.data ? current : { ...current, data: true }));
    setDataFocus((current) => ({ target, seq: (current?.seq ?? 0) + 1 }));
    document.getElementById("data-heading")?.scrollIntoView?.({ block: "start" });
  }

  const rowsMounted = page !== null;
  useEffect(() => {
    if (!openRow || !rowsMounted) return;
    document.getElementById(`${openRow.row}-heading`)?.scrollIntoView?.({ block: "start" });
  }, [openRow, rowsMounted]);

  const unavailable = failed ? (
    <>
      <p role="alert" className="dloop-error">
        Decision is unavailable right now.
      </p>
      <div className="dloop-button-row">
        <button type="button" className="btn alt" onClick={load}>
          Retry
        </button>
      </div>
    </>
  ) : null;

  if (page === null) {
    return <div className="dloop-page">{unavailable ?? <Loading>Loading Decision…</Loading>}</div>;
  }

  const rowProps = { page, values, writable, patch, api, onRefresh: load };

  return (
    <div className="dloop-page">
      {unavailable}
      {!writable ? <p className="dloop-hint">{t("decision_page.read_only")}</p> : null}
      <ProactiveCard page={page} writable={writable} patch={patch} onRefresh={load} />
      <HowItWorks enabled={page.enabled} onJump={jumpTo} />
      <section className="dloop-group" aria-labelledby="decision-notices">
        <GroupTitle id="decision-notices" step={1}>
          {t("decision_page.group.notices")}
        </GroupTitle>
        <WatchRow {...rowProps} open={open.watch} onToggle={() => toggleRow("watch")} />
        <SeesRow
          page={page}
          open={open.sees}
          onToggle={() => toggleRow("sees")}
          onOpenChat={onOpenChat}
          {...(chatTitle ? { chatTitle } : {})}
          {...(onOpenAction ? { onOpenAction } : {})}
        />
      </section>
      <section className="dloop-group" aria-labelledby="decision-decides">
        <GroupTitle id="decision-decides" step={2}>
          {t("decision_page.group.decides")}
        </GroupTitle>
        <ModelRow
          {...rowProps}
          onOpenUrl={onOpenUrl}
          onOpenContext={onOpenContext}
          open={open.model}
          onToggle={() => toggleRow("model")}
        />
        <PrivacyRow
          {...rowProps}
          onOpenUrl={onOpenUrl}
          onOpenContext={onOpenContext}
          open={open.privacy}
          onToggle={() => toggleRow("privacy")}
        />
      </section>
      <section className="dloop-group" aria-labelledby="decision-tells">
        <GroupTitle id="decision-tells" step={3}>
          {t("decision_page.group.tells")}
        </GroupTitle>
        <ReachRow {...rowProps} open={open.reach} onToggle={() => toggleRow("reach")} />
      </section>
      <section className="dloop-group" aria-labelledby="decision-actions">
        <GroupTitle id="decision-actions" step={4}>
          Work VIKI can start
        </GroupTitle>
        <DoRow
          {...rowProps}
          onOpenChat={onOpenChat}
          open={open.do}
          onToggle={() => toggleRow("do")}
        />
        <SavedRow
          {...rowProps}
          onPage={showPage}
          open={open.saved}
          onToggle={() => toggleRow("saved")}
        />
      </section>
      <section className="dloop-group" aria-labelledby="decision-history">
        <GroupTitle id="decision-history">{t("decision_page.group.history")}</GroupTitle>
        <HowRow
          {...rowProps}
          onOpenData={openData}
          open={open.how}
          onToggle={() => toggleRow("how")}
        />
        <LearningRow {...rowProps} open={open.learning} onToggle={() => toggleRow("learning")} />
        <DataRow
          {...rowProps}
          onJump={jumpTo}
          onOpenContext={onOpenContext}
          focus={dataFocus}
          open={open.data}
          onToggle={() => toggleRow("data")}
        />
      </section>
    </div>
  );
}
