/** The members of the thread in front, drawn for the right sidebar's Home tab: one row per Bot that
 * can be a member, with its state, an include checkbox and a way into its chat for this thread.
 * It takes plain props so the app wires the thread store; it imports neither. */
import { type ReactElement, useId } from "react";
import { MAX_THREAD_MEMBERS, type TeamThread, type ThreadMember } from "../../state/botThreads";
import type { LiveNowState } from "../../state/liveNow";
import { StateMark } from "../LeftRail/StateMark";
import { RailSection } from "../RightRail/RailSection";
import { BotFace } from "./BotFace";
import "./ThreadParticipants.css";

export interface ThreadParticipantsProps {
  thread: TeamThread;
  /** Every Bot that can be a member, in the panel's order: `threadOptions(thread, loaded)`. */
  options: readonly ThreadMember[];
  /** False when no persistent vault is open; nobody can then be added or removed. */
  canStart: boolean;
  /** `null` draws no mark: a Bot that is not a member of this thread has no state in it. */
  stateOf: (member: ThreadMember) => LiveNowState | null;
  onToggle: (threadId: string, option: ThreadMember) => void;
  onOpenChat: (sessionId: string) => void;
}

const NO_VAULT = "Open a persistent vault to start a Bot thread.";
const FULL = `A thread holds up to ${MAX_THREAD_MEMBERS} Bots. Turn one off to add another.`;

export function ThreadParticipants({
  thread,
  options,
  canStart,
  stateOf,
  onToggle,
  onOpenChat,
}: ThreadParticipantsProps): ReactElement {
  const idBase = useId();
  const enabledCount = thread.members.filter((member) => member.enabled).length;
  return (
    <RailSection title="Participants" className="thread-participants">
      <ul className="thread-participants-list">
        {options.map((option) => {
          const member = thread.members.find((row) => row.key === option.key);
          const checked = member?.enabled === true;
          const sessionId = member?.sessionId ?? null;
          const full = !checked && enabledCount >= MAX_THREAD_MEMBERS;
          const reason = !canStart ? NO_VAULT : full ? FULL : undefined;
          const reasonId = `${idBase}-${option.key}`;
          const state = stateOf(option);
          return (
            <li key={option.key} className="thread-participant" aria-label={option.name}>
              <BotFace
                profileId={option.profileId}
                identity={option.identity}
                name={option.name}
                size={24}
                decorative
              />
              <span className="thread-participant-name">{option.name}</span>
              {state ? <StateMark state={state} /> : null}
              <button
                type="button"
                className="btn txt sm"
                aria-label={`Open ${option.name} chat`}
                disabled={!sessionId}
                onClick={() => sessionId && onOpenChat(sessionId)}
              >
                Open Bot chat
              </button>
              <input
                type="checkbox"
                checked={checked}
                aria-label={`Include ${option.name}`}
                aria-describedby={reason ? reasonId : undefined}
                disabled={Boolean(reason)}
                onChange={() => onToggle(thread.id, option)}
              />
              {reason ? (
                <small id={reasonId} className="thread-participant-reason">
                  {reason}
                </small>
              ) : null}
            </li>
          );
        })}
      </ul>
    </RailSection>
  );
}
