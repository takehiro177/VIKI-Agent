/** A shared text that names Codex lists the agents, so it must name each of them. */
import { expect, test } from "vitest";
import { DATA_FLOWS, NPM_AGENTS } from "../productFacts";
import { CHAT_AGENTS, CHAT_CAPABILITIES } from "../state/chatAgents";
import { en } from "./index";

const leavesAnAgentOut = (text: string) =>
  text.includes("Codex") && !CHAT_AGENTS.every((agent) => text.includes(en[`chat.agent.${agent}`]));

test("a catalog text whose key names no agent names every agent or none but its own", () => {
  const offenders = Object.entries(en)
    .filter(([key]) => !CHAT_AGENTS.some((agent) => key.includes(agent)))
    .filter(([, text]) => leavesAnAgentOut(text))
    .map(([key]) => key);
  // Bots and handovers name only the agents that can take that work.
  expect(offenders.sort()).toEqual([
    "kanban.landing.next.unguarded",
    "settings.key.chat_worker_mode.desc",
    "settings.page.bots.desc",
  ]);
});

test("the update notice names exactly the agents checked through npm", () => {
  const updates = DATA_FLOWS.find(({ label }) => label === "Agent updates");
  expect(updates?.fact).toContain(NPM_AGENTS);
  for (const agent of CHAT_AGENTS) {
    expect(NPM_AGENTS.includes(en[`chat.agent.${agent}`])).toBe(CHAT_CAPABILITIES[agent].npm);
  }
});
