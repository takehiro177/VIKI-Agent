import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { keepListings } from "../../clients/app/connectionListing";
import {
  type ModelConnectionsApi,
  ModelConnectionsContext,
  type ModelConnectionsListing,
} from "../../clients/app/modelConnectionsApi";
import { ModelDefaultField } from "./ModelDefaultField";

afterEach(cleanup);
const id = "33333333-3333-4333-8333-333333333333";
const listing: ModelConnectionsListing = {
  revision: 1,
  default_model: null,
  connections: [
    {
      id,
      name: "Work endpoint",
      base_url: "https://example.invalid/v1",
      api_mode: "chat_completions",
      model: "vendor/model-x",
      model_ref: `viki-llm/${id}/vendor/model-x`,
      has_api_key: true,
      is_default: false,
    },
  ],
};
const never = () => new Promise<ModelConnectionsListing>(() => undefined);

function show(api: ModelConnectionsApi) {
  render(
    <ModelConnectionsContext.Provider value={api}>
      <ModelDefaultField value={null} labelId="label" disabled={false} onChange={() => undefined} />
    </ModelConnectionsContext.Provider>,
  );
}

test("a kept listing fills the options on the first render", async () => {
  const list = vi.fn<ModelConnectionsApi["list"]>().mockResolvedValueOnce(listing);
  list.mockImplementation(never);
  const api = keepListings({ list } as unknown as ModelConnectionsApi);
  await api.list();
  show(api);
  expect(screen.getByRole("option", { name: "Work endpoint · vendor/model-x" })).toBeTruthy();
});

test("an unwrapped api starts empty and fills after its read", async () => {
  show({ list: vi.fn(async () => listing) } as unknown as ModelConnectionsApi);
  expect(screen.queryByRole("option", { name: "Work endpoint · vendor/model-x" })).toBeNull();
  expect(
    await screen.findByRole("option", { name: "Work endpoint · vendor/model-x" }),
  ).toBeTruthy();
});
