import { expect, test, vi } from "vitest";
import { createCodexProviderApi } from "./codexProviderApi";

test("Codex status and native sign-in use separate authenticated calls", async () => {
  const status = {
    state: "ready",
    models: [{ value: "gpt-a", label: "GPT A", description: "" }],
    login_pending: false,
  };
  const fetchImpl = vi.fn<typeof fetch>();
  fetchImpl.mockResolvedValueOnce(Response.json(status));
  fetchImpl.mockResolvedValueOnce(Response.json({ opened: true }));
  fetchImpl.mockResolvedValueOnce(Response.json({ cancelled: true }));
  const api = createCodexProviderApi("launch-token", fetchImpl);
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

test("Codex status refuses malformed catalogs and exposes no server error details", async () => {
  const fetchImpl = vi.fn<typeof fetch>();
  fetchImpl.mockResolvedValueOnce(
    Response.json({ state: "ready", models: [{}], login_pending: false }),
  );
  fetchImpl.mockResolvedValueOnce(
    Response.json({ error: { message: "native detail" } }, { status: 409 }),
  );
  const api = createCodexProviderApi("launch-token", fetchImpl);
  await expect(api.status()).rejects.toThrow("codex_invalid_response");
  await expect(api.startLogin()).rejects.toThrow("codex_unavailable");
});
