/** The launcher answers from local settings and, for suggestion questions, a fresh view.
 * Free text never becomes a command, a provider prompt, a settings key or a preference value. */
import { createRef, useState } from "react";
import {
  type DecisionCandidate,
  type ItemAction,
  type ItemView,
  isActionName,
  type LauncherView,
} from "../../clients/decisionLoop/types";
import { t } from "../../i18n/t";
import { emptyView, type SessionView } from "../../state/view";
import { WATCH_ITEMS, watching } from "./rows/ReachRows";
import { itemActionLabel } from "./wording";

type Settings = Readonly<Record<string, unknown>>;

export interface DecisionAnswer {
  text: string;
  itemKey?: string;
  episodeId?: string;
  watchKey?: string;
  choices?: string[];
  link?: "proactive" | "watch" | "reach" | "privacy" | "how" | "do";
  proposal?: { key: string; value: number | boolean | "change" | "5m" | "15m"; before: unknown };
}

interface Exchange extends DecisionAnswer {
  id: string;
  question: string;
  saved?: boolean;
}

const TOPICS: Readonly<Record<string, { words: RegExp; candidates: DecisionCandidate[] }>> = {
  "decision.watch.tasks": {
    words: /\b(tasks?|due|overdue|deadlines?)\b/,
    candidates: ["tasks_due", "overdue_tasks", "tasks_ticked", "stalled_project"],
  },
  "decision.watch.inbox": { words: /\b(inbox|captures?)\b/, candidates: ["inbox", "inbox_triage"] },
  "decision.watch.vault_changes": {
    words: /\b(vault changes?|uncommitted)\b/,
    candidates: ["uncommitted", "note_link", "note_superseded", "code_look"],
  },
  "decision.watch.kanban": {
    words: /\b(kanban|cards?)\b/,
    candidates: [
      "card_needs_you",
      "card_stale",
      "seat_waiting",
      "seat_working",
      "seat_start",
      "seat_report",
    ],
  },
  "decision.watch.decisions": {
    // "Decision" alone is the page and the engine.
    words: /\b(decisions|(recorded|proposed) decision|decision notes?)\b/,
    candidates: ["decision_notes"],
  },
  "decision.watch.vault_health": {
    words: /\b(vault health|recovery)\b/,
    candidates: ["vault_recovery", "memory_drift"],
  },
  "decision.watch.approvals": {
    words: /\b(approvals?|permissions?)\b/,
    candidates: ["approvals", "chat_waiting"],
  },
  "decision.watch.chats": {
    words: /\b(chats?|agent runs?)\b/,
    candidates: [
      "agent_runs",
      "mission_report",
      "send_uncertain",
      "mcp_context",
      "context_handoff",
      "source_note",
      "long_task_look",
      "correction_look",
    ],
  },
  "decision.watch.routines": { words: /\b(routines?)\b/, candidates: ["routine"] },
  "decision.watch.messaging": { words: /\b(messaging|bridges?)\b/, candidates: ["bridge_stopped"] },
  "decision.watch.pulls": { words: /\b(prs?|pull requests?)\b/, candidates: ["commit_checks"] },
  "decision.watch.improve": {
    words: /\b(self[- ]improvement|skills?)\b/,
    candidates: ["skill_offer", "skill_suggest", "learn_source", "retro_due", "question_tune"],
  },
};

const CADENCE = [
  {
    value: "change",
    pattern: /\bevery (?:(?:1|one|a) )?(?:minute|min)\b/,
    label: "about every minute",
  },
  { value: "5m", pattern: /\bevery (5|five) ?(?:minutes?|mins?|m)\b/, label: "every 5 minutes" },
  {
    value: "15m",
    pattern: /\bevery (15|fifteen) ?(?:minutes?|mins?|m)\b/,
    label: "every 15 minutes",
  },
] as const;

/** The topic an action's card belongs to, told by what its button opens: the card's own type is
 * the action's name, and a saved action's name says nothing about its topic. */
function openedTopic(action: ItemAction): string | null {
  if (action.session_id) return "decision.watch.chats";
  if (action.type === "open_note")
    return action.ref?.startsWith("kanban/") ? "decision.watch.kanban" : "decision.watch.tasks";
  return action.type === "open_code" ? "decision.watch.pulls" : null;
}

function belongsTo(item: ItemView, key: string): boolean {
  return isActionName(item.candidate)
    ? item.actions.some((action) => openedTopic(action) === key)
    : TOPICS[key]?.candidates.includes(item.candidate) === true;
}

function explain(item: ItemView): DecisionAnswer {
  const sources = item.evidence
    .slice(0, 3)
    .map(({ label, ref }) => (ref && ref !== label ? `${label} (${ref})` : label));
  const next = item.actions.find((a) => a.primary) ?? item.actions[0];
  return {
    text: [
      item.what,
      item.why,
      sources.length > 0 && `From ${sources.join(", ")}`,
      next && `Next step · ${itemActionLabel(next)}`,
    ]
      .filter(Boolean)
      .join("\n"),
    itemKey: item.item_key,
    episodeId: item.episode_id,
  };
}

export function answerDecision(
  question: string,
  view: LauncherView,
  values: Settings,
  previous?: DecisionAnswer,
): DecisionAnswer;
/** A missing view leaves questions about suggestions and weekly feedback in the editor. */
export function answerDecision(
  question: string,
  view: LauncherView | null,
  values: Settings,
  previous?: DecisionAnswer,
): DecisionAnswer | null;
export function answerDecision(
  question: string,
  view: LauncherView | null,
  values: Settings,
  previous?: DecisionAnswer,
): DecisionAnswer | null {
  const query = question.toLowerCase().replace(/[’']/g, "").trim();
  const topics = WATCH_ITEMS.filter((item) => TOPICS[item.key]?.words.test(query));
  const negative =
    /\b(dont|do not|stop|never|no longer|ignore|turn (?:(?:it|that) )?off|disable|no more)\b/.test(
      query,
    );
  const reverse = /\b(dont|do not|never) (turn off|ignore|disable|stop|turn on|enable)\b/.test(
    query,
  );
  const watch =
    /\b(watch|watching|track|tracking|monitor|turn on|turn off|enable|disable|ignore|remind me|reminding me|notify me|notifying me|let me know|keep an eye on|be (?:more )?proactive|tell me when|alert me)\b/.test(
      query,
    );
  const followUp =
    /^(?:please )?(?:stop watching (?:it|that)|turn (?:it |that )?(?:on|off)|turn (?:on|off) (?:it|that)|watch (?:that|it))[.!?]*$/.test(
      query,
    );
  const topic =
    followUp && previous?.watchKey
      ? WATCH_ITEMS.find((item) => item.key === previous.watchKey)
      : topics.length === 1
        ? topics[0]
        : undefined;
  const questionOnly = /^(what|why|how|do you|are you|when|does|which)\b/.test(query);
  const cadence = CADENCE.filter((option) => option.pattern.test(query));
  if (
    /\b(checks?|checking|scan|cadence)\b/.test(query) &&
    (cadence.length > 0 || /\b(how often|minutes?|cadence|less often|more often)\b/.test(query))
  ) {
    const key = "decision.cadence";
    const current = CADENCE.find((option) => option.value === values[key]) ?? CADENCE[0];
    const option =
      cadence.length === 1 && !negative && !questionOnly && !topics.length ? cadence[0] : undefined;
    const change = option && option.value !== current.value;
    const paused = view && view.state !== "on" ? ` Proactive VIKI is ${view.state}.` : "";
    return {
      text: change
        ? `Check all watched topics ${option.label} instead of ${current.label}? ${t("decision_page.watch.cadence_hint")}${paused}`
        : `VIKI checks all watched topics ${current.label}. ${t("decision_page.watch.cadence_hint")}${paused}`,
      link: "watch",
      ...(change
        ? { proposal: { key, value: option.value, before: values[key] } }
        : {
            choices: CADENCE.filter((entry) => entry.value !== current.value).map(
              (entry) => `Check ${entry.label.replace("about ", "")}`,
            ),
          }),
    };
  }
  if ((watch || followUp) && topic) {
    const enabled = watching(topic, values);
    const hint =
      negative && topic.dep
        ? ` ${t(topic.dep)}`
        : topic.key === "decision.watch.pulls" && !negative
          ? " VIKI uses the GitHub CLI to read pull requests and check results."
          : "";
    const paused = view && view.state !== "on" ? ` Proactive VIKI is ${view.state}.` : "";
    const ambiguous =
      reverse ||
      /\b(only|except|unless|without|not|less|no)\b/.test(
        query.replace("do not", "").replace("no more", "").replace("no longer", ""),
      ) ||
      (negative && /\b(turn on|enable|turn (it|that) on)\b/.test(query));
    const offer = !questionOnly && !ambiguous && enabled === negative;
    return {
      text: offer
        ? `Turn ${negative ? "off " : "on "}${topic.label}?${hint}${paused}`
        : `${topic.label + (enabled ? " · On." : " · Off.") + paused} ${typeof topic.description === "string" ? topic.description : t(topic.description.key)}`,
      watchKey: topic.key,
      link: "watch",
      ...(offer
        ? { proposal: { key: topic.key, value: !negative, before: values[topic.key] } }
        : {
            choices: questionOnly
              ? [enabled ? "Turn it off" : "Turn it on", "How often do you check?"]
              : ["How often do you check?"],
          }),
    };
  }
  if (/\b(nudges?|interruptions?|fewer notifications|less often|more often)\b/.test(query)) {
    const key = "decision.nudges_per_hour";
    const raw = values[key];
    const current = raw === 0 || raw === 1 ? raw : 2;
    const atMost = /\bmore than\b/.test(query); // "no more than 1" names the limit, not "none"
    const value =
      topics.length > 0 ||
      reverse ||
      questionOnly ||
      /\b(day|daily|minutes?|weekly|week)\b/.test(query)
        ? current
        : /\b(zero|0)\b/.test(query) || (!atMost && (negative || /\bno\b/.test(query)))
          ? 0
          : /\b(one|1|once)\b/.test(query)
            ? 1
            : /\b(two|2|twice)\b/.test(query)
              ? 2
              : /\b(less|fewer)\b/.test(query)
                ? Math.max(0, current - 1)
                : /\bmore\b/.test(query) && !atMost
                  ? Math.min(2, current + 1)
                  : current;
    return {
      text:
        current === value
          ? `Nudge limit per hour · ${current}`
          : "Change the hourly nudge limit from " +
            current +
            " to " +
            value +
            `? ${t("decision_page.reach.nudges_hint")}`,
      link: "reach",
      ...(current !== value ? { proposal: { key, value, before: raw } } : {}),
    };
  }
  if (
    (watch && !/\balerts\b/.test(query)) ||
    /\b(watching|topics?|proactive|tracking)\b/.test(query)
  ) {
    const watched = WATCH_ITEMS.filter((item) => watching(item, values)).map((item) => item.label);
    return {
      text:
        (view ? `Proactive VIKI is ${view.state}.\n` : "") +
        "Topics turned on · " +
        (watched.join(", ") || "None") +
        "\nName one topic to change.",
      choices: [
        values["decision.watch.pulls"] === true
          ? "Stop watching pull requests"
          : "Watch pull requests",
        "How often do you check?",
      ],
      link: "watch",
    };
  }
  if (/\b(privacy|send|shared|sharing|private)\b/.test(query)) {
    return {
      text: "Review the examples of what the Decision model receives and exclude private folders or tags.",
      link: "privacy",
    };
  }
  if (/\b(quiet|alerts?|notifications?)\b/.test(query)) {
    return {
      text:
        "Alerts are " +
        (values["decision.alerts"] === true ? "on." : "off.") +
        " You can set quiet hours and unmute topics here.",
      link: "reach",
    };
  }
  if (/\b(weekly|held back|feedback|missed)\b/.test(query)) {
    if (!view) return null;
    return {
      text: view.review.due
        ? `Suggestions waiting for review · ${view.review.count}`
        : "No weekly check is due.",
      link: "how",
    };
  }
  if (/\b(automatic|automatically|grants?|start work)\b/.test(query)) {
    return { text: "Review what VIKI can start and which tasks need your approval.", link: "do" };
  }
  if (!view) return null;
  if (view.state === "off")
    return {
      text: "Proactive VIKI is off. Turn it on to check for suggestions.",
      link: "proactive",
    };
  const prior = view.items.findIndex(
    (item) => item.item_key === previous?.itemKey && item.episode_id === previous.episodeId,
  );
  if (previous?.itemKey && /\b(why|that|this|explain|next|else|another)\b/.test(query) && !topic) {
    if (prior < 0) return { text: "That suggestion has closed. Ask what needs you now." };
    const next = view.items[prior + (/\b(next|else|another)\b/.test(query) ? 1 : 0)];
    return next ? explain(next) : { text: "That was the last open suggestion." };
  }
  const item = topic
    ? view.items.find((entry) => belongsTo(entry, topic.key))
    : /\b(suggest\w*|what needs|what should|why|attention|priorit\w*|next|recommend\w*|important|urgent|help me decide)\b/.test(
          query,
        )
      ? view.items[0]
      : null;
  if (item) return explain(item);
  if (item === null)
    return {
      text: "I can explain suggestions or help you choose what VIKI watches. Try “What needs me?” or “Fewer nudges”.",
      link: "watch",
    };
  return {
    text:
      (topic ? `No open suggestions for ${topic.label}.` : "No open suggestions.") +
      (topic && !watching(topic, values) ? " Watching this topic is off." : "") +
      (view.state === "paused" ? " Checks are paused." : ""),
    link: view.state === "paused" ? "proactive" : "watch",
    ...(topic && !watching(topic, values) ? { watchKey: topic.key, choices: ["Turn it on"] } : {}),
  };
}

function newThread(scope: string) {
  // Keep an unsent question across outside clicks without re-rendering App on every keystroke.
  return { scope, turns: [] as Exchange[], draft: createRef<string>() };
}

/** Kept by App while the panel is closed. A vault switch discards the previous scope,
 * including any pending proposal and the short answer the voice loop was reading. */
export function useDecisionChat(scope: string) {
  const [thread, setThread] = useState(() => newThread(scope));
  const turns = thread.scope === scope ? thread.turns : [];
  if (thread.scope !== scope) setThread(newThread(scope));
  const last = turns.at(-1);
  function ask(question: string, view: LauncherView | null, values: Settings): boolean {
    const reply = answerDecision(question, view, values, last);
    if (!reply) return false;
    const next = { id: crypto.randomUUID(), question, ...reply };
    setThread({ ...thread, turns: [...turns.slice(-29), next] });
    return true;
  }
  function saved(id: string) {
    setThread((current) =>
      current.scope !== scope
        ? current
        : {
            ...current,
            turns: current.turns.map((turn) => (turn.id === id ? { ...turn, saved: true } : turn)),
          },
    );
  }
  // The existing hands-free loop reads only the newest completed reply.
  let voiceView: SessionView | undefined;
  if (last) {
    voiceView = emptyView(scope);
    voiceView.turns.push({
      id: last.id,
      user: null,
      status: "success",
      usage: null,
      durationMs: 0,
      history: false,
      blocks: [{ kind: "text", id: last.id, text: last.text, done: true }],
    });
  }
  return { scope, turns, last, ask, saved, voiceView, draft: thread.draft };
}
