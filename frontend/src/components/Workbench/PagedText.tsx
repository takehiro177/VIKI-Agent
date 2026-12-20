import { useEffect, useEffectEvent, useState } from "react";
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

function Page({ load, path, onKeep }: PagedTextProps) {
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

  if (result?.step !== step)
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
        <button type="button" className="btn txt sm" onClick={() => setStep({ ...step })}>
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
  if (
    (step.size !== undefined && step.size !== page.size) ||
    (step.expectedStart !== undefined && step.expectedStart !== page.start) ||
    page.end !== (step.before ?? page.size) ||
    page.end === page.start
  ) {
    return (
      <div role="alert" className="code-reason">
        <p>The file changed while you were reading it.</p>
        <button type="button" className="btn txt sm" onClick={() => setStep({})}>
          Reload
        </button>
      </div>
    );
  }

  function go(next: Step) {
    onKeep?.();
    setStep(next);
  }
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: double-clicking the preview has the same effect as its Keep open button.
    <div className="code-file paged-text" onDoubleClick={onKeep}>
      <div className="code-file-actions">
        <button
          type="button"
          className="btn txt sm"
          disabled={page.start === 0}
          onClick={() =>
            go({
              before: page.start,
              size: page.size,
              newer: { ...step, before: page.end, expectedStart: page.start, size: page.size },
            })
          }
        >
          Older
        </button>
        <span role="status">
          Bytes {page.start + 1}–{page.end} of {page.size}
        </span>
        <button
          type="button"
          className="btn txt sm"
          disabled={!step.newer}
          onClick={() => {
            if (step.newer) go(step.newer);
          }}
        >
          Newer
        </button>
      </div>
      {/* One text node keeps a page of short lines from mounting hundreds of thousands of rows. */}
      <section className="code-lines paged-text-body" aria-label={path}>
        <pre>{page.text}</pre>
      </section>
    </div>
  );
}

export function PagedText(props: PagedTextProps) {
  return <Page key={props.path} {...props} />;
}
