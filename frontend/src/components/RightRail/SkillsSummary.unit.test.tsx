import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type {
  NativeAssetsApi,
  NativeAssetView,
  NativeCatalog,
  NativeSource,
} from "../../clients/profiles/nativeAssetsApi";
import { en } from "../../i18n";
import { SkillsSummary, VaultSkillReferences } from "./SkillsSummary";

afterEach(cleanup);

const user: NativeSource = { source_id: "user:a", provider: "claude", scope: "user" };
const workspace: NativeSource = {
  source_id: "workspace:a",
  provider: "claude",
  scope: "workspace",
};

function asset(kind: NativeAssetView["kind"], source: NativeSource): NativeAssetView {
  return {
    source_id: source.source_id,
    source_scope: source.scope,
    provider: "claude",
    relative_id: kind === "skill" ? "skills/example/SKILL.md" : "agents/example.md",
    kind,
    name: "Example",
    description: null,
    model: null,
    tools: [],
    digest: "a".repeat(64),
    observed_at: "2026-10-04T00:00:00.000Z",
    supported_fields: [],
    unsupported_fields: [],
    launch_supported: false,
  };
}

function catalog(source = workspace, extra: Partial<NativeCatalog> = {}): NativeCatalog {
  return {
    source_id: source.source_id,
    provider: "claude",
    source_scope: source.scope,
    assets: [],
    partial: false,
    partial_reasons: [],
    scanned_entries: 2,
    scanned_bytes: 128,
    omitted: 0,
    ...extra,
  };
}

function api(extra: Partial<NativeAssetsApi> = {}): NativeAssetsApi {
  return {
    sources: vi.fn(async () => [workspace]),
    catalog: vi.fn(async () => catalog()),
    ...extra,
  };
}

async function read(client: NativeAssetsApi, onOpen = vi.fn()) {
  await act(async () =>
    render(<SkillsSummary api={client} contextKey="workspace:1" onOpen={onOpen} />),
  );
}

test("vault file references accept only a matching Claude workspace, file and safe name", async () => {
  const source = { ...workspace, source_id: "claude:workspace:one" };
  const valid = { ...asset("skill", source), name: "example" };
  const client = api({
    catalog: vi.fn(async () =>
      catalog(source, {
        partial: true,
        assets: [
          valid,
          { ...valid, source_id: "claude:user", source_scope: "user" },
          { ...valid, source_id: "claude:workspace:other" },
          { ...valid, source_scope: "user" },
          { ...valid, kind: "agent" },
          { ...valid, relative_id: "skills/alias/SKILL.md" },
          { ...valid, name: "../bad", relative_id: "skills/../bad/SKILL.md" },
          { ...valid, name: "a b", relative_id: "skills/a b/SKILL.md" },
        ],
      }),
    ),
  });
  const insert = vi.fn();
  render(<VaultSkillReferences agent="codex" api={client} workspaceId="one" insert={insert} />);
  fireEvent.click(screen.getByText("Vault skills by path"));
  const list = await screen.findByRole("list", { name: "Vault skills by path" });
  expect(client.sources).not.toHaveBeenCalled();
  expect(screen.getByText(/list is incomplete/)).toBeTruthy();
  expect(within(list).getAllByRole("button")).toHaveLength(1);
  expect(insert).not.toHaveBeenCalled();
  fireEvent.click(within(list).getByRole("button", { name: "Use example by path" }));
  expect(insert).toHaveBeenCalledWith(
    "Use the skill at .claude/skills/example/SKILL.md for this task.",
  );
});

test("a late vault read and a personal catalog cannot offer a file after a workspace change", async () => {
  const pending = deferred<NativeCatalog>();
  const read = vi
    .fn<NativeAssetsApi["catalog"]>()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(catalog(user));
  const client = api({ catalog: read });
  const insert = vi.fn();
  const panel = (id: string) => (
    <VaultSkillReferences agent="codex" api={client} workspaceId={id} insert={insert} />
  );
  const { rerender } = render(panel("one"));
  fireEvent.click(screen.getByText("Vault skills by path"));
  await screen.findByText("Reading vault skills…");
  rerender(panel("two"));
  await screen.findByText("Could not read this vault’s skills.");
  expect(read.mock.calls[0]?.[1]?.aborted).toBe(true);
  const source = { ...workspace, source_id: "claude:workspace:one" };
  await act(async () =>
    pending.resolve(
      catalog(source, {
        assets: [{ ...asset("skill", source), name: "example" }],
      }),
    ),
  );
  expect(screen.queryByText("Use by path")).toBeNull();
  expect(insert).not.toHaveBeenCalled();
});

test.each([
  { sources: [user, workspace], selected: workspace, label: "Folder" },
  { sources: [user], selected: user, label: "User" },
])("counts only Skills from the preferred $label source and opens once", async (input) => {
  const onOpen = vi.fn();
  const client = api({
    sources: vi.fn(async () => input.sources),
    catalog: vi.fn(async () =>
      catalog(input.selected, {
        assets: [asset("agent", input.selected), asset("skill", input.selected)],
      }),
    ),
  });
  await read(client, onOpen);
  expect(client.sources).toHaveBeenCalledTimes(1);
  expect(client.catalog).toHaveBeenCalledTimes(1);
  expect(client.catalog).toHaveBeenCalledWith(input.selected.source_id, expect.any(AbortSignal));
  expect(screen.getByText(`${input.label} source: ${input.selected.source_id}`)).toBeTruthy();
  expect(screen.getByText("Skills returned: 1")).toBeTruthy();
  expect(screen.getByText("Catalog coverage: complete")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open Skills" }));
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(client.catalog).toHaveBeenCalledTimes(1);
});

test.each([false, true])(
  "distinguishes a successful empty catalog with partial=%s",
  async (partial) => {
    await read(
      api({
        catalog: vi.fn(async () =>
          catalog(workspace, {
            partial,
            partial_reasons: partial ? ["entry_limit", "unreadable"] : [],
            omitted: partial ? 3 : 0,
          }),
        ),
      }),
    );
    expect(screen.getByText("Skills returned: 0")).toBeTruthy();
    expect(screen.getByText(`Catalog coverage: ${partial ? "partial" : "complete"}`)).toBeTruthy();
    expect(
      screen.getByText(
        partial
          ? "No skills were returned; this catalog is partial."
          : "No skills were returned by this complete catalog.",
      ),
    ).toBeTruthy();
    if (partial) {
      expect(screen.getByText("Omitted catalog entries: 3")).toBeTruthy();
      expect(screen.getByText("entry_limit")).toBeTruthy();
      expect(screen.getByText("unreadable")).toBeTruthy();
    }
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

test.each(["sources", "catalog"] as const)(
  "failed %s reads never report a successful zero",
  async (stage) => {
    const client = api({
      [stage]: vi.fn(async () => {
        throw new Error("synthetic read failure");
      }),
    });
    await read(client);
    expect(screen.getByRole("alert").textContent).toBe(
      stage === "sources"
        ? "Skill sources could not be read."
        : "Skills catalog could not be read.",
    );
    expect(screen.queryByText("Skills returned: 0")).toBeNull();
    expect(screen.queryByText(/No skills were returned/)).toBeNull();
    if (stage === "sources") expect(client.catalog).not.toHaveBeenCalled();
  },
);

test("a successful no-source response does not invent an empty catalog", async () => {
  const client = api({ sources: vi.fn(async () => []) });
  await read(client);
  expect(screen.getByText("No native sources are available.")).toBeTruthy();
  expect(client.catalog).not.toHaveBeenCalled();
  expect(screen.queryByText("Skills returned: 0")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test("source Retry is deliberate and disabled while the source read is pending", async () => {
  const pending = deferred<NativeSource[]>();
  const client = api({
    sources: vi
      .fn()
      .mockRejectedValueOnce(new Error("synthetic source failure"))
      .mockReturnValueOnce(pending.promise),
  });
  await read(client);
  expect(client.sources).toHaveBeenCalledTimes(1);
  expect(client.catalog).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect((screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("Loading skill sources…")).toBeTruthy();
  expect(client.sources).toHaveBeenCalledTimes(2);
  expect(client.catalog).not.toHaveBeenCalled();
  await act(async () => pending.resolve([workspace]));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("Skills returned: 0")).toBeTruthy();
  expect(client.sources).toHaveBeenCalledTimes(2);
  expect(client.catalog).toHaveBeenCalledTimes(1);
});

test("partial catalog Retry retains last-read truth through failure and clears it on success", async () => {
  const pending = deferred<NativeCatalog>();
  const last = catalog(workspace, {
    assets: [asset("skill", workspace)],
    partial: true,
    partial_reasons: ["entry_limit"],
    omitted: 3,
  });
  const client = api({
    catalog: vi
      .fn()
      .mockResolvedValueOnce(last)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(catalog()),
  });
  await read(client);
  const details = screen.getByText("entry_limit").closest("details");
  expect(details).toBeTruthy();
  expect(details?.hasAttribute("open")).toBe(false);
  expect(screen.getByText("Omitted catalog entries: 3").closest("details")).toBe(details);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect((screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("Skills returned: 1")).toBeTruthy();
  expect(screen.getByText("Folder source: workspace:a")).toBeTruthy();
  expect(screen.getByText("Last successful read; current catalog read is pending.")).toBeTruthy();
  await act(async () => pending.reject(new Error("synthetic catalog failure")));
  expect(screen.getByRole("alert").textContent).toBe("Skills catalog could not be read.");
  expect(screen.getByText("Skills returned: 1")).toBeTruthy();
  expect(screen.getByText("Catalog coverage: partial")).toBeTruthy();
  expect(screen.getByText("Last successful read; current catalog read failed.")).toBeTruthy();
  expect(client.sources).toHaveBeenCalledTimes(1);
  expect(client.catalog).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await act(async () => {});
  expect(screen.getByText("Skills returned: 0")).toBeTruthy();
  expect(screen.getByText("Catalog coverage: complete")).toBeTruthy();
  expect(screen.queryByText(/Last successful read/)).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(client.sources).toHaveBeenCalledTimes(1);
  expect(client.catalog).toHaveBeenCalledTimes(3);
});

test.each([
  { boundary: "api", failure: false },
  { boundary: "api", failure: true },
  { boundary: "context", failure: false },
  { boundary: "context", failure: true },
])(
  "$boundary clears retained data and ignores obsolete failure=$failure",
  async ({ boundary, failure }) => {
    const pending = deferred<NativeCatalog>();
    const next = deferred<NativeCatalog>();
    const initial = catalog(workspace, { assets: [asset("skill", workspace)], partial: true });
    const client = api({
      sources: vi.fn().mockResolvedValueOnce([workspace]).mockResolvedValue([user]),
      catalog: vi
        .fn()
        .mockResolvedValueOnce(initial)
        .mockReturnValueOnce(pending.promise)
        .mockReturnValueOnce(next.promise),
    });
    const view = render(<SkillsSummary api={client} contextKey="workspace:1" onOpen={vi.fn()} />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByText("Skills returned: 1")).toBeTruthy();
    const oldSignal = vi.mocked(client.catalog).mock.calls[1]?.[1];
    const fresh =
      boundary === "api"
        ? api({ sources: vi.fn(async () => [user]), catalog: vi.fn(() => next.promise) })
        : client;
    view.rerender(
      <SkillsSummary
        api={fresh}
        contextKey={boundary === "api" ? "workspace:1" : "workspace:2"}
        onOpen={vi.fn()}
      />,
    );
    expect(screen.queryByText("Skills returned: 1")).toBeNull();
    expect(screen.queryByText(/Last successful read/)).toBeNull();
    expect(oldSignal?.aborted).toBe(true);
    await act(async () => next.resolve(catalog(user)));
    expect(screen.getByText("User source: user:a")).toBeTruthy();
    expect(screen.getByText("Skills returned: 0")).toBeTruthy();
    await act(async () => {
      if (failure) pending.reject(new Error("obsolete catalog failure"));
      else pending.resolve(initial);
    });
    expect(screen.getByText("User source: user:a")).toBeTruthy();
    expect(screen.getByText("Skills returned: 0")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/Last successful read/)).toBeNull();
  },
);

test("ignored-abort source completion after unmount never starts a catalog", async () => {
  const pending = deferred<NativeSource[]>();
  const client = api({ sources: vi.fn(() => pending.promise) });
  const view = render(<SkillsSummary api={client} contextKey="workspace:1" onOpen={vi.fn()} />);
  const signal = vi.mocked(client.sources).mock.calls[0]?.[0];
  view.unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () => pending.resolve([workspace]));
  expect(client.catalog).not.toHaveBeenCalled();
});

test("count and coverage stay outside collapsed long source details", async () => {
  const longSource = { ...workspace, source_id: `workspace:${"long name".repeat(80)}<b>` };
  const onOpen = vi.fn();
  const client = api({
    sources: vi.fn(async () => [longSource]),
    catalog: vi.fn(async () =>
      catalog(longSource, {
        assets: [asset("agent", longSource), asset("skill", longSource)],
        partial: true,
        omitted: 2,
        partial_reasons: ["entry_limit"],
      }),
    ),
  });
  const view = render(<SkillsSummary api={client} contextKey="workspace:1" onOpen={onOpen} />);
  await act(async () => {});
  const details = view.container.querySelector("details");
  expect(details?.open).toBe(false);
  expect(screen.getByText("Skills returned: 1").closest("details")).toBeNull();
  expect(screen.getByText("Catalog coverage: partial").closest("details")).toBeNull();
  expect(screen.getByText(`Folder source: ${longSource.source_id}`).closest("details")).toBe(
    details,
  );
  expect(screen.getByText("Omitted catalog entries: 2").closest("details")).toBeTruthy();
  expect(view.container.querySelector("b")).toBeNull();
  if (!details) throw new Error("Missing Skills details");
  details.open = true;
  fireEvent.click(screen.getByRole("button", { name: "Open Skills" }));
  expect(onOpen).toHaveBeenCalledTimes(1);
  expect(client.sources).toHaveBeenCalledTimes(1);
  expect(client.catalog).toHaveBeenCalledTimes(1);
});

test.each(["sources", "catalog", "empty", "pending"] as const)(
  "%s absence or failure remains an unknown count",
  async (stage) => {
    const client = api(
      stage === "pending"
        ? { sources: vi.fn(() => deferred<NativeSource[]>().promise) }
        : stage === "empty"
          ? { sources: vi.fn(async () => []) }
          : {
              [stage]: vi.fn(async () => {
                throw new Error("synthetic read failure");
              }),
            },
    );
    render(<SkillsSummary api={client} contextKey="workspace:1" onOpen={vi.fn()} />);
    await act(async () => {});
    expect(screen.getByText("Skills returned: unknown").closest("details")).toBeNull();
    expect(screen.queryByText("Skills returned: 0")).toBeNull();
    expect(screen.queryByText(/Catalog coverage:/)).toBeNull();
    if (stage === "empty")
      expect(screen.getByText("No sources available.").closest("details")).toBeNull();
    else
      expect(
        screen
          .getByText(stage === "pending" ? /Read pending\./ : /Read failed\./)
          .closest("details"),
      ).toBeNull();
    if (stage !== "catalog") expect(client.catalog).not.toHaveBeenCalled();
  },
);

test.each([false, true])("an empty catalog keeps coverage partial=%s", async (partial) => {
  render(
    <SkillsSummary
      api={api({ catalog: vi.fn(async () => catalog(workspace, { partial })) })}
      contextKey="workspace:1"
      onOpen={vi.fn()}
    />,
  );
  await act(async () => {});
  expect(screen.getByText("Skills returned: 0").closest("details")).toBeNull();
  expect(
    screen.getByText(`Catalog coverage: ${partial ? "partial" : "complete"}`).closest("details"),
  ).toBeNull();
  expect(
    screen
      .getByText(
        partial
          ? "No skills were returned; this catalog is partial."
          : "No skills were returned by this complete catalog.",
      )
      .closest("details"),
  ).toBeTruthy();
});

test("Retry retains count and freshness outside details through pending and failure", async () => {
  const pending = deferred<NativeCatalog>();
  const client = api({
    catalog: vi
      .fn()
      .mockResolvedValueOnce(
        catalog(workspace, {
          assets: [asset("skill", workspace)],
          partial: true,
        }),
      )
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(catalog()),
  });
  render(<SkillsSummary api={client} contextKey="workspace:1" onOpen={vi.fn()} />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(screen.getByText("Skills returned: 1").closest("details")).toBeNull();
  expect(
    screen.getByText("Last successful read; current catalog read is pending.").closest("details"),
  ).toBeNull();
  expect((screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => pending.reject(new Error("synthetic catalog failure")));
  expect(screen.getByText("Skills returned: 1")).toBeTruthy();
  expect(
    screen.getByText("Last successful read; current catalog read failed.").closest("details"),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await act(async () => {});
  expect(screen.getByText("Skills returned: 0")).toBeTruthy();
  expect(screen.queryByText(/Last successful read/)).toBeNull();
  expect(client.sources).toHaveBeenCalledTimes(1);
  expect(client.catalog).toHaveBeenCalledTimes(3);
});

test.each(["api", "context"] as const)(
  "%s replacement ignores an obsolete catalog",
  async (boundary) => {
    const old = deferred<NativeCatalog>();
    const client = api({ catalog: vi.fn(() => old.promise) });
    const view = render(<SkillsSummary api={client} contextKey="workspace:1" onOpen={vi.fn()} />);
    await act(async () => {});
    const signal = vi.mocked(client.catalog).mock.calls[0]?.[1];
    const fresh = boundary === "api" ? api() : client;
    if (boundary === "context") vi.mocked(client.catalog).mockResolvedValueOnce(catalog());
    view.rerender(
      <SkillsSummary
        api={fresh}
        contextKey={boundary === "api" ? "workspace:1" : "workspace:2"}
        onOpen={vi.fn()}
      />,
    );
    await act(async () => {});
    expect(signal?.aborted).toBe(true);
    expect(screen.getByText("Skills returned: 0")).toBeTruthy();
    await act(async () => old.resolve(catalog(workspace, { assets: [asset("skill", workspace)] })));
    expect(screen.getByText("Skills returned: 0")).toBeTruthy();
    expect(screen.queryByText("Skills returned: 1")).toBeNull();
  },
);

test("the footer prioritizes observed activity and browses all returned exact refs without another read", async () => {
  const items = [
    { name: "Same", relative_id: "skills/one/SKILL.md", description: "First" },
    { name: "Same", relative_id: "skills/two/SKILL.md", description: "Second" },
    { name: "Third", relative_id: "skills/three/SKILL.md", description: null },
    {
      name: "Fourth",
      relative_id: "skills/four/SKILL.md",
      description: "<img src=x onerror=alert(1)> Fourth description",
    },
  ];
  const client = api({
    catalog: vi.fn(async () =>
      catalog(workspace, {
        partial: true,
        assets: items.map((item) => ({ ...asset("skill", workspace), ...item })),
      }),
    ),
  });
  const activity = <p>Current skill activity</p>;
  const view = render(<SkillsSummary api={client} contextKey="workspace:1" activity={activity} />);
  await act(async () => {});
  expect(view.container.querySelector(".skills-preview-row")).toBeNull();
  expect(screen.getByText("Current skill activity")).toBeTruthy();
  expect(view.container.querySelector(".rail-section-body > details > summary")?.textContent).toBe(
    "Skills details",
  );
  const browse = view.container.querySelector<HTMLDetailsElement>(".skills-browser");
  expect(browse?.querySelector("summary")?.textContent).toBe("Browse Skills (4)");
  if (!browse) throw new Error("Missing Skills browser disclosure");
  fireEvent.click(browse);
  const input = screen.getByRole("searchbox", { name: "Search Skills" });
  expect(view.container.querySelectorAll(".skills-browser-row")).toHaveLength(4);
  expect(screen.getByText("Skills shown: 4 of 4 returned")).toBeTruthy();
  expect(screen.getByText("Ref: skills/one/SKILL.md")).toBeTruthy();
  expect(screen.getByText("Ref: skills/two/SKILL.md")).toBeTruthy();
  expect(view.container.querySelector("img")).toBeNull();
  expect(screen.getByText("<img src=x onerror=alert(1)> Fourth description")).toBeTruthy();
  fireEvent.change(input, { target: { value: "Fourth description" } });
  expect(view.container.querySelectorAll(".skills-browser-row")).toHaveLength(1);
  expect(screen.getByText("Skills shown: 1 of 4 returned")).toBeTruthy();
  fireEvent.change(input, { target: { value: "no match" } });
  expect(screen.getByText("Skills shown: 0 of 4 returned")).toBeTruthy();
  expect(screen.getByText("No returned Skills match this search.")).toBeTruthy();
  expect(view.container.textContent).toContain("Catalog coverage: partial");
  expect(client.sources).toHaveBeenCalledTimes(1);
  expect(client.catalog).toHaveBeenCalledTimes(1);
});

test("the catalog is read again when its tab comes to the front, with the list on screen", async () => {
  const pending = deferred<NativeCatalog>();
  const one = asset("skill", workspace);
  const client = api({
    catalog: vi
      .fn()
      .mockResolvedValueOnce(catalog(workspace, { assets: [one] }))
      .mockReturnValueOnce(pending.promise),
  });
  const summary = (active: boolean) => (
    <SkillsSummary api={client} contextKey="workspace:1" active={active} />
  );
  const view = render(summary(false));
  await act(async () => {});
  expect(screen.getByText("Skills returned: 1")).toBeTruthy();
  view.rerender(summary(true));
  expect(client.catalog).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Skills returned: 1")).toBeTruthy();
  const written = { ...one, name: "Written", relative_id: "skills/written/SKILL.md" };
  await act(async () => pending.resolve(catalog(workspace, { assets: [one, written] })));
  expect(screen.getByText("Skills returned: 2")).toBeTruthy();
  expect(screen.getByText("Written")).toBeTruthy();
  // Leaving the tab reads nothing.
  view.rerender(summary(false));
  expect(client.catalog).toHaveBeenCalledTimes(2);
  expect(client.sources).toHaveBeenCalledTimes(1);
});

test("missing Skills opener preserves known data", async () => {
  const client = api({
    catalog: vi.fn(async () => catalog(workspace, { assets: [asset("skill", workspace)] })),
  });
  render(<SkillsSummary api={client} contextKey="workspace:1" />);
  await act(async () => {});
  expect(screen.getByText("Skills returned: 1")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open Skills" })).toBeNull();
  expect(client.sources).toHaveBeenCalledTimes(1);
  expect(client.catalog).toHaveBeenCalledTimes(1);
});

test.each([false, true])(
  "unmount aborts the catalog read and ignores a late failure=%s",
  async (failure) => {
    const pending = deferred<NativeCatalog>();
    const client = api({ catalog: vi.fn(() => pending.promise) });
    const view = render(<SkillsSummary api={client} contextKey="workspace:1" />);
    await act(async () => {});
    const signal = vi.mocked(client.catalog).mock.calls[0]?.[1];
    view.unmount();
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      if (failure) pending.reject(new Error("late catalog failure"));
      else pending.resolve(catalog(workspace, { assets: [asset("skill", workspace)] }));
    });
    expect(view.container.childElementCount).toBe(0);
    expect(client.catalog).toHaveBeenCalledTimes(1);
  },
);

test.each([
  { field: "name", query: "日本語", refs: ["skills/日本/SKILL.md"] },
  { field: "description", query: "灯り", refs: ["skills/日本/SKILL.md"] },
  { field: "relative_id", query: "skills/other", refs: ["skills/other/SKILL.md"] },
  {
    field: "source_id",
    query: workspace.source_id,
    refs: ["skills/日本/SKILL.md", "skills/other/SKILL.md"],
  },
])(
  "Skills search filters only the current catalog's $field without another read",
  async ({ query, refs }) => {
    const client = api({
      catalog: vi.fn(async () =>
        catalog(workspace, {
          assets: [
            {
              ...asset("skill", workspace),
              name: "日本語 SKILL",
              description: "灯り detail",
              relative_id: "skills/日本/SKILL.md",
            },
            { ...asset("skill", workspace), name: "Other", relative_id: "skills/other/SKILL.md" },
            asset("agent", workspace),
          ],
          partial: true,
          partial_reasons: ["deadline"],
        }),
      ),
    });
    const view = render(<SkillsSummary api={client} contextKey="workspace:1" />);
    await act(async () => {});
    const input = screen.getByRole("searchbox", { name: "Search Skills", hidden: true });
    fireEvent.change(input, { target: { value: query } });
    const rows = view.container.querySelectorAll(".skills-browser-row");
    expect(
      [...rows].map((row) => within(row as HTMLElement).getByText(/^Ref:/).textContent),
    ).toEqual(refs.map((ref) => `Ref: ${ref}`));
    expect(screen.getByText("Skills returned: 2")).toBeTruthy();
    expect(screen.getByText("Catalog coverage: partial")).toBeTruthy();
    expect(screen.getByText(`Skills shown: ${refs.length} of 2 returned`)).toBeTruthy();
    expect(client.sources).toHaveBeenCalledTimes(1);
    expect(client.catalog).toHaveBeenCalledTimes(1);
  },
);

test("clearing a Skills no-match search restores exact rows without changing catalog coverage", async () => {
  const client = api({
    catalog: vi.fn(async () =>
      catalog(workspace, {
        assets: [asset("skill", workspace)],
        partial: true,
        partial_reasons: ["deadline"],
      }),
    ),
  });
  const view = render(<SkillsSummary api={client} contextKey="workspace:1" />);
  await act(async () => {});
  const input = screen.getByRole("searchbox", { name: "Search Skills", hidden: true });
  fireEvent.change(input, { target: { value: "no such skill" } });
  expect(view.container.querySelector(".skills-browser-row")).toBeNull();
  expect(screen.getByText("Skills shown: 0 of 1 returned")).toBeTruthy();
  expect(screen.getByText("No returned Skills match this search.")).toBeTruthy();
  expect(screen.getByText("Skills returned: 1")).toBeTruthy();
  expect(screen.getByText("Catalog coverage: partial")).toBeTruthy();
  fireEvent.change(input, { target: { value: "" } });
  expect(screen.getByText("Ref: skills/example/SKILL.md")).toBeTruthy();
  expect(screen.getByText("Skills shown: 1 of 1 returned")).toBeTruthy();
  expect(screen.queryByText("No returned Skills match this search.")).toBeNull();
  expect(client.sources).toHaveBeenCalledTimes(1);
  expect(client.catalog).toHaveBeenCalledTimes(1);
});

test.each([false, true])(
  "search of a known empty catalog preserves partial=%s",
  async (partial) => {
    const client = api({ catalog: vi.fn(async () => catalog(workspace, { partial })) });
    render(<SkillsSummary api={client} contextKey="workspace:1" />);
    await act(async () => {});
    fireEvent.change(screen.getByRole("searchbox", { name: "Search Skills", hidden: true }), {
      target: { value: "日本語" },
    });
    expect(screen.getByText("Skills shown: 0 of 0 returned")).toBeTruthy();
    expect(screen.queryByText("No returned Skills match this search.")).toBeNull();
    expect(screen.getByText("Skills returned: 0")).toBeTruthy();
    expect(screen.getByText(`Catalog coverage: ${partial ? "partial" : "complete"}`)).toBeTruthy();
  },
);

test.each(["api", "context"] as const)(
  "the search query stays when the %s changes and filters the next catalog",
  async (boundary) => {
    const current = [
      { ...asset("skill", workspace), name: "日本語 Current" },
      { ...asset("skill", workspace), name: "Other", relative_id: "skills/other/SKILL.md" },
    ];
    const client = api({
      catalog: vi.fn(async () => catalog(workspace, { assets: [asset("skill", workspace)] })),
    });
    const view = render(<SkillsSummary api={client} contextKey="workspace:1" />);
    await act(async () => {});
    fireEvent.change(screen.getByRole("searchbox", { name: "Search Skills", hidden: true }), {
      target: { value: "日本語" },
    });
    const next = vi.fn(async () => catalog(workspace, { assets: current }));
    const fresh = boundary === "api" ? api({ catalog: next }) : client;
    if (boundary === "context") vi.mocked(client.catalog).mockImplementationOnce(next);
    view.rerender(
      <SkillsSummary api={fresh} contextKey={boundary === "api" ? "workspace:1" : "workspace:2"} />,
    );
    await act(async () => {});
    const input = screen.getByRole("searchbox", { name: "Search Skills", hidden: true });
    expect((input as HTMLInputElement).value).toBe("日本語");
    expect(screen.getByText("Skills shown: 1 of 2 returned")).toBeTruthy();
    expect(screen.getByText("日本語 Current")).toBeTruthy();
  },
);

test("the vault skills note names the chat's own agent", () => {
  const name = en["chat.agent.codex"];
  const words = en as Record<string, string>;
  words["chat.agent.codex"] = "Sample";
  try {
    render(<VaultSkillReferences agent="codex" api={api()} workspaceId="one" insert={vi.fn()} />);
    expect(document.body.textContent).toContain("This does not install a Sample skill.");
  } finally {
    words["chat.agent.codex"] = name;
  }
});
