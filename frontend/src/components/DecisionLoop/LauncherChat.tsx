/** Decision-only conversation. The host keeps the thread alive across panel opens. */
import { type ReactElement, useLayoutEffect, useRef, useState } from "react";
import type { LauncherView } from "../../clients/decisionLoop/types";
import { HandsFreeNotice, HandsFreeStrip, HandsFreeToggle } from "../../voice/HandsFreeControls";
import { withoutSpokenAnswerRequest } from "../../voice/spokenAnswer";
import type { UseHandsFree } from "../../voice/useHandsFree";
import { Composer } from "../Composer/Composer";
import type { useDecisionChat } from "./decisionChat";
import "./LauncherChat.css";

const LINKS = {
  watch: "Choose topics",
  reach: "Notification settings",
  privacy: "Review sharing",
  how: "Review suggestions",
  proactive: "Proactive VIKI",
  do: "Review permissions",
};

export interface LauncherChatProps {
  thread: ReturnType<typeof useDecisionChat>;
  view: LauncherView | null;
  values: Readonly<Record<string, unknown>> | null;
  writable: boolean;
  checking: boolean;
  patch: (changes: Record<string, unknown>) => Promise<unknown>;
  onOpenDecision: (row: string) => void;
  handsFree?: UseHandsFree;
  voiceShortcut?: { aria: string; label: string };
}

export function LauncherChat({
  thread,
  view,
  values,
  writable,
  checking,
  patch,
  onOpenDecision,
  handsFree,
  voiceShortcut,
}: LauncherChatProps): ReactElement {
  const messages = useRef<HTMLDivElement>(null);
  const [initialDraft] = useState(() => thread.draft.current ?? "");
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState<"settings" | "view" | "saving" | "save_failed" | null>(null);
  const { last, turns } = thread;
  const proposal = last?.proposal;
  const stale = proposal && values && values[proposal.key] !== proposal.before;
  const disabled = !values || !writable || saving || Boolean(stale);
  const fresh = checking ? null : view;
  const notice =
    issue &&
    {
      settings: "Decision settings are unavailable. Your question is still in the editor.",
      view: checking
        ? "Still checking suggestions. Try again shortly."
        : "Retry loading suggestions before sending your question.",
      saving: "Still saving your change.",
      save_failed: "Could not save. Try again.",
    }[issue];

  useLayoutEffect(() => {
    const host = messages.current;
    if (host && (last || notice)) host.scrollTop = host.scrollHeight;
  }, [last, notice]);

  useLayoutEffect(() => {
    if (
      (issue === "view" && fresh) ||
      (issue === "settings" && values) ||
      (issue === "saving" && !saving)
    )
      setIssue(null);
  }, [issue, fresh, values, saving]);

  async function ask(text: string): Promise<boolean> {
    if (!values) {
      setIssue("settings");
      return false;
    }
    if (saving) {
      setIssue("saving");
      return false;
    }
    const answered = thread.ask(withoutSpokenAnswerRequest(text) ?? text, fresh, values);
    setIssue(answered ? null : "view");
    return answered;
  }

  function choose(text: string): void {
    void ask(text);
    focusComposer();
  }

  function focusComposer(): void {
    messages.current?.parentElement?.querySelector("textarea")?.focus();
  }

  async function apply(): Promise<void> {
    if (disabled || !last || last.saved || !proposal) return;
    setIssue(null);
    focusComposer();
    setSaving(true);
    try {
      await patch({ [proposal.key]: proposal.value });
      thread.saved(last.id);
    } catch {
      setIssue("save_failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="dloop-chat">
      <div
        ref={messages}
        className="dloop-chat-messages"
        role="log"
        aria-label="Decision conversation"
      >
        {turns.length === 0 ? (
          <div className="dloop-chat-start">
            <strong>Ask about Decision</strong>
            <div className="dloop-chat-choices">
              {["What needs me?", "What do you watch?", "Fewer nudges"].map((question) => (
                <button
                  key={question}
                  type="button"
                  className="btn alt sm"
                  disabled={!values || (question === "What needs me?" && !fresh)}
                  onClick={() => choose(question)}
                >
                  {question}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {turns.map((turn) => (
          <div key={turn.id} className="dloop-chat-turn">
            <p className="dloop-chat-question">{turn.question}</p>
            <p>{turn.text}</p>
            {turn.saved ? <strong>Saved</strong> : null}
          </div>
        ))}
        {proposal && !last?.saved && !saving ? (
          stale ? (
            <p>Settings changed. Ask again to review the new value.</p>
          ) : !writable ? (
            <p>Settings are read-only.</p>
          ) : null
        ) : null}
        {last && (last.link || proposal) ? (
          <div className="dloop-chat-choices">
            {proposal && !last.saved ? (
              <button
                type="button"
                className="btn go sm"
                disabled={disabled}
                onClick={() => void apply()}
              >
                {saving ? "Saving…" : "Apply change"}
              </button>
            ) : null}
            {last.choices?.map((label) => (
              <button
                key={label}
                type="button"
                className="btn alt sm"
                disabled={!values}
                onClick={() => choose(label)}
              >
                {label}
              </button>
            ))}
            {last.link ? (
              <button
                type="button"
                className="btn txt sm"
                onClick={() => last.link && onOpenDecision(last.link)}
              >
                {LINKS[last.link]}
              </button>
            ) : null}
          </div>
        ) : null}
        {notice ? (
          <p className="dloop-error" role="alert">
            {notice}
          </p>
        ) : null}
      </div>
      {handsFree ? <HandsFreeNotice handsFree={handsFree} /> : null}
      {handsFree ? <HandsFreeStrip handsFree={handsFree} /> : null}
      <Composer
        label="Message VIKI"
        placeholder="Ask about suggestions or change a setting"
        quietWhenIdle
        attachmentControl={false}
        defaultValue={initialDraft}
        onEdit={(text) => {
          thread.draft.current = text;
          if (issue !== "save_failed") setIssue(null);
        }}
        running={false}
        onSend={ask}
        onStop={() => {}}
        {...(handsFree
          ? {
              handsFree: handsFree.bridge,
              voiceControl: (primary: boolean) => (
                <span className="hands-free-voice" data-primary={primary}>
                  <HandsFreeToggle
                    handsFree={handsFree}
                    primary={primary}
                    {...(voiceShortcut ? { shortcut: voiceShortcut } : {})}
                  />
                </span>
              ),
            }
          : {})}
      />
    </div>
  );
}
