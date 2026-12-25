import {
  type ReactElement,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { TextPage } from "../../clients/textPage";
import "./PagedText.css";

interface PagedTextProps {
  load: (before?: number, signal?: AbortSignal) => Promise<TextPage>;
  path: string;
  onKeep?: () => void;
}

interface Step {
  before?: number;
  expectedStart?: number;
  size?: number;
  // A UTF-8 character can shorten a page. Retain offsets, never the page bodies.
  newer?: Step;
}

type Result = { step: Step; page: TextPage } | { step: Step; error: "missing" | "failed" };

/** Whether `page` is not the window `step` asked for: the file changed since. */
function moved(step: Step, page: TextPage): boolean {
  return (
    (step.size !== undefined && step.size !== page.size) ||
    (step.expectedStart !== undefined && step.expectedStart !== page.start) ||
    page.end !== (step.before ?? page.size) ||
    page.end === page.start
  );
}

function Page({ load, path, onKeep }: PagedTextProps) {
  const host = useRef<HTMLDivElement>(null);
  // Set by the reader's own buttons: one that goes away with its view hands focus to the next.
  const keepFocus = useRef(false);
  const [step, setStep] = useState<Step>({});
  const [result, setResult] = useState<Result | null>(null);
  const read = useEffectEvent((signal: AbortSignal) => load(step.before, signal));

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function fetchPage() {
      try {
        const page = await read(signal);
        if (!signal.aborted) setResult({ step, page });
      } catch (error) {
        if (signal.aborted) return;
        const missing = error instanceof Error && error.message === "not_found";
        setResult({ step, error: missing ? "missing" : "failed" });
      }
    }
    void fetchPage();
    return () => controller.abort();
  }, [step]);

  useLayoutEffect(() => {
    if (!result || !keepFocus.current) return;
    keepFocus.current = false;
    if (document.activeElement === document.body)
      host.current?.querySelector<HTMLButtonElement>('button:not([aria-disabled="true"])')?.focus();
  }, [result]);

  function ask(next: Step) {
    keepFocus.current = true;
    setStep(next);
  }
  return (
    <div className="paged-text-host" ref={host}>
      {view()}
    </div>
  );

  function view(): ReactElement {
    const loading = result?.step !== step;
    // The page on screen stays, with its buttons, until the next one is read.
    if (!result || (loading && ("error" in result || moved(result.step, result.page))))
      return (
        <p role="status" className="code-reason">
          Loading…
        </p>
      );
    if ("error" in result) {
      return result.error === "missing" ? (
        <p role="alert" className="code-reason">
          Can't find this file. It may have been deleted or moved.
        </p>
      ) : (
        <div role="alert" className="code-reason">
          <p>Couldn't read this file.</p>
          <button type="button" className="btn txt sm" onClick={() => ask({ ...step })}>
            Retry
          </button>
        </div>
      );
    }

    const { page } = result;
    if (page.reason !== null) {
      return (
        <div className="code-reason">
          <p>
            {page.reason === "binary"
              ? "This file is binary, so it can't be shown as text."
              : "This file's encoding can't be shown as text."}
          </p>
          <span>{page.size} bytes</span>
        </div>
      );
    }
    if (page.size === 0) return <p className="code-reason">This file is empty.</p>;
    if (moved(result.step, page)) {
      return (
        <div role="alert" className="code-reason">
          <p>The file changed while you were reading it.</p>
          <button type="button" className="btn txt sm" onClick={() => ask({})}>
            Reload
          </button>
        </div>
      );
    }

    const at = result.step;
    const older =
      loading || page.start === 0
        ? undefined
        : {
            before: page.start,
            size: page.size,
            newer: { ...at, before: page.end, expectedStart: page.start, size: page.size },
          };
    const newer = loading ? undefined : at.newer;
    function go(next: Step | undefined) {
      if (!next) return;
      onKeep?.();
      ask(next);
    }
    // aria-disabled, not disabled: a button that goes off while pressed would drop the focus.
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: double-clicking the preview has the same effect as its Keep open button.
      <div className="code-file paged-text" onDoubleClick={onKeep}>
        <div className="code-file-actions">
          <button
            type="button"
            className="btn txt sm"
            aria-disabled={!older}
            onClick={() => go(older)}
          >
            Older
          </button>
          <span role="status">
            {loading ? "Loading…" : `Bytes ${page.start + 1}–${page.end} of ${page.size}`}
          </span>
          <button
            type="button"
            className="btn txt sm"
            aria-disabled={!newer}
            onClick={() => go(newer)}
          >
            Newer
          </button>
        </div>
        {/* One text node keeps a page of short lines from mounting hundreds of thousands of rows. */}
        <section
          key={page.start}
          className="code-lines paged-text-body"
          aria-label={path}
          aria-busy={loading}
        >
          <pre>{page.text}</pre>
        </section>
      </div>
    );
  }
}

export function PagedText(props: PagedTextProps) {
  return <Page key={props.path} {...props} />;
}
