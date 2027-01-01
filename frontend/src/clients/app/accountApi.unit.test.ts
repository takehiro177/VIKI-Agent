import { expect, test, vi } from "vitest";
import { createAccountApi } from "./accountApi";

test("Codex status and native sign-in use separate authenticated calls", async () => {
  const status = {
    state: "ready",
    version: "0.166.0",
    models: [
      {
        value: "gpt-a",
        label: "GPT A",
        description: "",
        reasoning_efforts: ["low", "medium"],
        default_reasoning_effort: "medium",
        is_default: true,
      },
    ],
    login_pending: false,
    login_failed: true,
  };
  const fetchImpl = vi.fn<typeof fetch>();
  fetchImpl.mockResolvedValueOnce(Response.json(status));
  fetchImpl.mockResolvedValueOnce(Response.json({ opened: true }));
  fetchImpl.mockResolvedValueOnce(Response.json({ cancelled: true }));
  const api = createAccountApi("codex", "launch-token", fetchImpl);
  expect(await api.status()).toEqual(status);
  await api.startLogin();
  await api.cancelLogin();
  expect(
    fetchImpl.mock.calls.map(([path, options]) => [path, options?.method, options?.headers]),
  ).toEqual([
    ["/api/v2/provider/codex", "GET", { authorization: "Bearer launch-token" }],
    ["/api/v2/provider/codex/login", "POST", { authorization: "Bearer launch-token" }],
    ["/api/v2/provider/codex/login", "DELETE", { authorization: "Bearer launch-token" }],
  ]);
});

test("Codex status preserves only the notify reason and a bounded config path", async () => {
  const status = {
    state: "unavailable",
    models: [],
    version: null,
    login_pending: false,
    login_failed: false,
    reason: "notify",
    config_path: "/app data/codex/config.toml",
  };
  const fetchImpl = vi.fn<typeof fetch>();
  const api = createAccountApi("codex", "", fetchImpl);
  for (const config_path of [status.config_path, "C:\\app data\\codex\\config.toml"]) {
    fetchImpl.mockResolvedValueOnce(Response.json({ ...status, config_path, message: "detail" }));
    expect(await api.status()).toEqual({ ...status, config_path });
  }
  for (const change of [
    { reason: "other" },
    { state: "ready" },
    { login_pending: true },
    { config_path: null },
    { config_path: "config.toml" },
    { config_path: "/app data/codex/other" },
    { config_path: "/app\ndata/codex/config.toml" },
    { config_path: `/${"x".repeat(32_768)}/codex/config.toml` },
  ]) {
    fetchImpl.mockResolvedValueOnce(Response.json({ ...status, ...change }));
    await expect(api.status()).rejects.toThrow("codex_invalid_response");
  }
});

test("Codex status refuses malformed catalogs and exposes no server error details", async () => {
  const fetchImpl = vi.fn<typeof fetch>();
  fetchImpl.mockResolvedValueOnce(
    Response.json({ state: "ready", models: [], login_pending: false, login_failed: "detail" }),
  );
  fetchImpl.mockResolvedValueOnce(
    Response.json({ state: "ready", models: [{}], login_pending: false }),
  );
  fetchImpl.mockResolvedValueOnce(
    Response.json({ error: { message: "native detail" } }, { status: 409 }),
  );
  const api = createAccountApi("codex", "launch-token", fetchImpl);
  await expect(api.status()).rejects.toThrow("codex_invalid_response");
  await expect(api.status()).rejects.toThrow("codex_invalid_response");
  await expect(api.startLogin()).rejects.toThrow("codex_unavailable");
});

test("Codex window readings preserve zero and represent unavailable data explicitly", async () => {
  const fetchImpl = vi.fn<typeof fetch>();
  const api = createAccountApi("codex", "launch-token", fetchImpl);
  const reading = {
    observed_at: null,
    status: null,
    limiting: null,
    utilization: null,
    resets_at: null,
    windows: [
      { id: "five_hour", utilization: 0.28, resets_at: 1797752400 },
      { id: "seven_day", utilization: 0, resets_at: null },
    ],
  };
  fetchImpl.mockResolvedValueOnce(Response.json({ observation: reading }));
  fetchImpl.mockResolvedValueOnce(
    Response.json({
      observation: { ...reading, windows: reading.windows.slice(1) },
    }),
  );
  fetchImpl.mockResolvedValueOnce(
    Response.json({
      observation: {
        ...reading,
        windows: [{ ...reading.windows[1], utilization: false }],
      },
    }),
  );
  expect(await api.limits()).toEqual(reading);
  expect(await api.limits()).toEqual({
    ...reading,
    windows: reading.windows.slice(1),
  });
  await expect(api.limits()).rejects.toThrow("codex_invalid_response");
  expect(fetchImpl.mock.calls[0]).toEqual([
    "/api/v2/provider/codex/limits",
    expect.objectContaining({
      method: "GET",
      headers: { authorization: "Bearer launch-token" },
    }),
  ]);
});

test("a file VIKI Agent did not write is passed on with its absolute path", async () => {
  const status = {
    state: "unavailable",
    models: [],
    version: null,
    login_pending: false,
    login_failed: false,
    reason: "settings",
    config_path: "/app data/copilot/mcp-config.json",
  };
  const fetchImpl = vi.fn<typeof fetch>();
  const api = createAccountApi("copilot", "", fetchImpl);
  for (const config_path of [status.config_path, "C:\\app data\\copilot\\config.json"]) {
    fetchImpl.mockResolvedValueOnce(Response.json({ ...status, config_path }));
    expect(await api.status()).toEqual({ ...status, config_path });
  }
  for (const change of [
    { state: "ready" },
    { login_pending: true },
    { config_path: null },
    { config_path: "config.json" },
    { config_path: "/app\ndata/config.json" },
    { config_path: `/${"x".repeat(32_768)}` },
  ]) {
    fetchImpl.mockResolvedValueOnce(Response.json({ ...status, ...change }));
    await expect(api.status()).rejects.toThrow("codex_invalid_response");
  }
});

test.each([
  ["codex", 30_000],
  ["copilot", 95_000], // its program unpacks itself at its first start
] as const)("only the status of %s waits as long as its program may need", async (agent, wait) => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const fetchImpl = vi.fn<typeof fetch>();
  fetchImpl.mockResolvedValueOnce(
    Response.json({ state: "ready", models: [], login_pending: false }),
  );
  fetchImpl.mockResolvedValueOnce(Response.json({ observation: null }));
  const api = createAccountApi(agent, "", fetchImpl);
  await api.status();
  expect(timeout).toHaveBeenLastCalledWith(wait);
  await api.limits();
  expect(timeout).toHaveBeenLastCalledWith(30_000);
  timeout.mockRestore();
});
