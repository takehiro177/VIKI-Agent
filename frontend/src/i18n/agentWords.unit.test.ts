/** A shared text that names Codex lists the agents, so it must name each of them. */
import { expect, test } from "vitest";
import updates from "../components/Settings/UpdatesCard.tsx?raw";
import facts from "../productFacts.ts?raw";
import { CHAT_AGENTS } from "../state/chatAgents";
import { en } from "./index";

const leavesAnAgentOut = (text: string) =>
  text.includes("Codex") && !CHAT_AGENTS.every((agent) => text.includes(en[`chat.agent.${agent}`]));

test("a catalog text whose key names no agent names every agent or none but its own", () => {
  const offenders = Object.entries(en)
    .filter(([key]) => !CHAT_AGENTS.some((agent) => key.includes(agent)))
    .filter(([, text]) => leavesAnAgentOut(text))
    .map(([key]) => key);
  // Only a Codex Bot has a mode without the app's checks, so this step is about Codex alone.
  expect(offenders).toEqual(["kanban.landing.next.unguarded"]);
});

test.each([
  ["UpdatesCard.tsx", updates],
  ["productFacts.ts", facts],
])("each sentence of %s that names Codex names every agent", (_file, source) => {
  const sentences = (source.match(/"(?:[^"\\\n]|\\.)*"/g) ?? []).flatMap((text) =>
    text.split(/(?<=\.)\s+/),
  );
  expect(sentences.filter((sentence) => sentence.includes("Codex"))).not.toEqual([]);
  expect(sentences.filter(leavesAnAgentOut)).toEqual([]);
});
