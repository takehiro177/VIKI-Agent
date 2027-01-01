import { expect, test, vi } from "vitest";
import { CHAT_AGENTS } from "../../state/chatAgents";
import { createCliUpdatesApi } from "./cliUpdatesApi";

const row = {
  id: "claude",
  plan: "update",
  command: "claude update",
  version: "2.1.358",
  latest: "2.1.359",
  state: "idle",
  previous: "",
  reason: "",
  output: "",
};
// The client requires a row for every chat agent.
const body = {
  running: false,
  agents: CHAT_AGENTS.map((id) => ({ ...row, id, latest: id === "claude" ? row.latest : "" })),
};

function answering(value: unknown, status = 200) {
  return vi.fn(async (_path: string | URL | Request, _init?: RequestInit) =>
    Response.json(value, { status }),
  );
}

test("status reads and updateAll posts to the same path with the window token and no body", async () => {
  const fetchImpl = answering(body);
  const api = createCliUpdatesApi("tok", fetchImpl);
  expect(await api.status()).toEqual(body);
  expect(await api.updateAll()).toEqual(body);
  expect(fetchImpl.mock.calls.map(([path, init]) => [path, init?.method, init?.body])).toEqual([
    ["/api/v2/cli-updates", "GET", undefined],
    ["/api/v2/cli-updates", "POST", undefined],
  ]);
  expect(fetchImpl.mock.calls[0]?.[1]?.headers).toEqual({ authorization: "Bearer tok" });
});

test("every reason the server can send is accepted", async () => {
  for (const reason of ["locked", "timeout", "start", "exit", "offline"]) {
    const value = {
      ...body,
      agents: [{ ...row, state: "failed", reason }, ...body.agents.slice(1)],
    };
    await expect(createCliUpdatesApi("t", answering(value)).status()).resolves.toEqual(value);
  }
});

test.each([
  ["running", { ...body, running: "no" }],
  ["one agent", { ...body, agents: [row] }],
  ["order", { ...body, agents: [body.agents[1], row, ...body.agents.slice(2)] }],
  ["plan", { ...body, agents: [{ ...row, plan: "auto" }, ...body.agents.slice(1)] }],
  ["state", { ...body, agents: [{ ...row, state: "done" }, ...body.agents.slice(1)] }],
  ["reason", { ...body, agents: [{ ...row, reason: "disk" }, ...body.agents.slice(1)] }],
  ["command", { ...body, agents: [{ ...row, command: null }, ...body.agents.slice(1)] }],
  ["version", { ...body, agents: [{ ...row, version: "v2" }, ...body.agents.slice(1)] }],
  ["latest", { ...body, agents: [{ ...row, latest: undefined }, ...body.agents.slice(1)] }],
  ["previous", { ...body, agents: [{ ...row, previous: 1 }, ...body.agents.slice(1)] }],
  ["output", { ...body, agents: [{ ...row, output: null }, ...body.agents.slice(1)] }],
])("a bad %s is rejected", async (_name, value) => {
  await expect(createCliUpdatesApi("t", answering(value)).status()).rejects.toThrow();
});

test("a refusal is an error", async () => {
  const api = createCliUpdatesApi("t", answering(body, 403));
  await expect(api.updateAll()).rejects.toThrow();
});
