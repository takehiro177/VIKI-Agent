import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  createFakeDecisionLoopApi,
  decisionLoopExamples,
} from "../../../clients/decisionLoop/fake";
import type { ModelErrorCode, PageView } from "../../../clients/decisionLoop/types";
import { t } from "../../../i18n/t";
import { ModelRow, PrivacyRow, type SetupRowsProps } from "./SetupRows";

afterEach(() => {
  cleanup();
});

type PagePatch = Partial<Omit<PageView, "model" | "privacy" | "today">> & {
  model?: Partial<PageView["model"]>;
  privacy?: Partial<PageView["privacy"]>;
  today?: Partial<PageView["today"]>;
};

function pageWith(overrides: PagePatch = {}): PageView {
  const page = decisionLoopExamples().page;
  const { model, privacy, today, ...rest } = overrides;
  return {
    ...page,
    ...rest,
    model: { ...page.model, ...model },
    privacy: { ...page.privacy, ...privacy },
    today: { ...page.today, ...today },
  };
}

function versionGroup() {
  return within(screen.getByRole("group", { name: "Version" }));
}

/** The Advanced disclosure is a closed `details`; open it, as a user click would, so its
 * controls can be queried. */
function openAdvanced(): void {
  for (const summary of document.querySelectorAll<HTMLElement>("#model-body details > summary")) {
    fireEvent.click(summary);
  }
}

function baseProps(overrides: Partial<SetupRowsProps> = {}): SetupRowsProps {
  return {
    page: pageWith(),
    values: {},
    writable: true,
    patch: vi.fn().mockResolvedValue(undefined),
    api: createFakeDecisionLoopApi(),
    onRefresh: vi.fn(),
    onOpenUrl: vi.fn(),
    onOpenContext: vi.fn(),
    ...overrides,
  };
}

test("ModelRow's Get a key opens TypeSafe's site through onOpenUrl", () => {
  const onOpenUrl = vi.fn();
  render(<ModelRow {...baseProps({ onOpenUrl })} />);
  fireEvent.click(screen.getByRole("button", { name: "Get a key" }));
  expect(onOpenUrl).toHaveBeenCalledWith("https://typesafe.ai");
});

test("ModelRow shows a password field, never pre-filled, when no key is saved", () => {
  render(<ModelRow {...baseProps({ page: pageWith({ model: { key: "missing" } }) })} />);
  const input = screen.getByLabelText("Key") as HTMLInputElement;
  expect(input.type).toBe("password");
  expect(input.getAttribute("autocomplete")).toBe("off");
  expect(input.value).toBe("");
});

test("ModelRow's Save calls api.saveKey, clears the field and refreshes", async () => {
  const api = createFakeDecisionLoopApi();
  const onRefresh = vi.fn();
  render(
    <ModelRow {...baseProps({ page: pageWith({ model: { key: "missing" } }), api, onRefresh })} />,
  );
  const input = screen.getByLabelText("Key") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "sk-live-abc123" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
  expect(api.requests).toEqual([{ method: "saveKey", args: ["sk-live-abc123"] }]);
  expect(input.value).toBe("");
});

test("ModelRow's Save button stays disabled for a blank key", () => {
  render(<ModelRow {...baseProps({ page: pageWith({ model: { key: "missing" } }) })} />);
  expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
});

test("ModelRow shows 'A key is saved.' with Replace and Remove when a key is saved", () => {
  render(<ModelRow {...baseProps({ page: pageWith({ model: { key: "saved" } }) })} />);
  expect(screen.getByText("A key is saved.")).toBeTruthy();
  expect(screen.queryByLabelText("Key")).toBeNull();
  expect(screen.getByRole("button", { name: "Replace" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
});

test("ModelRow's Replace shows the empty field again", () => {
  render(<ModelRow {...baseProps({ page: pageWith({ model: { key: "saved" } }) })} />);
  fireEvent.click(screen.getByRole("button", { name: "Replace" }));
  const input = screen.getByLabelText("Key") as HTMLInputElement;
  expect(input.value).toBe("");
  expect(screen.queryByText("A key is saved.")).toBeNull();
});

test("ModelRow's Remove asks to confirm before calling api.removeKey", async () => {
  const api = createFakeDecisionLoopApi();
  const onRefresh = vi.fn();
  render(
    <ModelRow {...baseProps({ page: pageWith({ model: { key: "saved" } }), api, onRefresh })} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  expect(screen.getByText(/Remove the saved key\?/)).toBeTruthy();
  expect(api.requests).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
  expect(api.requests).toEqual([{ method: "removeKey", args: [] }]);
});

test("ModelRow's Remove confirm Cancel removes nothing", () => {
  const api = createFakeDecisionLoopApi();
  render(<ModelRow {...baseProps({ page: pageWith({ model: { key: "saved" } }), api })} />);
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
  expect(api.requests).toEqual([]);
});

test("ModelRow's version choice labels the pinned option from page.model.version.display", () => {
  render(
    <ModelRow
      {...baseProps({
        page: pageWith({ model: { version: { setting: "pinned", display: "9.9.9" } } }),
      })}
    />,
  );
  openAdvanced();
  expect(versionGroup().getByRole("radio", { name: "Pinned 9.9.9" })).toBeTruthy();
  expect(versionGroup().getByRole("radio", { name: "Latest stable" })).toBeTruthy();
  expect(versionGroup().getByRole("radio", { name: "Preview" })).toBeTruthy();
});

test("ModelRow's version choice patches decision.model_version and refreshes", async () => {
  const patch = vi.fn().mockResolvedValue(undefined);
  const onRefresh = vi.fn();
  render(<ModelRow {...baseProps({ patch, onRefresh })} />);
  openAdvanced();
  fireEvent.click(versionGroup().getByRole("radio", { name: "Latest stable" }));
  await waitFor(() => expect(patch).toHaveBeenCalledWith({ "decision.model_version": "latest" }));
  expect(onRefresh).toHaveBeenCalledTimes(1);
});

const TEST_ERROR_CASES: ReadonlyArray<readonly [ModelErrorCode, string]> = [
  ["key_rejected", "TypeSafe refused the key."],
  ["unreachable", "TypeSafe could not be reached."],
  ["rate_limited", "TypeSafe asked VIKI to slow down."],
  ["overloaded", "TypeSafe is busy. Try again later."],
  ["no_key", "Save a key first."],
  ["refused", "The test failed."],
  ["too_large", "The test failed."],
  ["invalid_reply", "The test failed."],
  ["failed", "The test failed."],
];

for (const [code, text] of TEST_ERROR_CASES) {
  test(`ModelRow's Test shows "${text}" for ${code}`, async () => {
    const api = createFakeDecisionLoopApi({
      test_result: { ok: false, latency_ms: null, version: null, error: code },
    });
    render(<ModelRow {...baseProps({ api })} />);
    fireEvent.click(screen.getByRole("button", { name: "Test" }));
    await screen.findByText(text);
  });
}

test("ModelRow's Test shows Answered in N ms on success", async () => {
  const api = createFakeDecisionLoopApi({
    test_result: { ok: true, latency_ms: 112, version: "1.14.0", error: null },
  });
  render(<ModelRow {...baseProps({ api })} />);
  fireEvent.click(screen.getByRole("button", { name: "Test" }));
  await screen.findByText("Answered in 112 ms");
});

test("ModelRow's Test falls back to the generic failure text when the call itself fails", async () => {
  const api = createFakeDecisionLoopApi();
  api.fail("test", "unavailable");
  render(<ModelRow {...baseProps({ api })} />);
  fireEvent.click(screen.getByRole("button", { name: "Test" }));
  await screen.findByText("The test failed.");
});

test("ModelRow refreshes the page after a test, win or lose", async () => {
  const onRefresh = vi.fn();
  render(<ModelRow {...baseProps({ onRefresh })} />);
  fireEvent.click(screen.getByRole("button", { name: "Test" }));
  await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
});

test("ModelRow shows the last error in the Test's own words", () => {
  render(
    <ModelRow {...baseProps({ page: pageWith({ model: { last_error: "rate_limited" } }) })} />,
  );
  expect(screen.getByText("Last error: TypeSafe asked VIKI to slow down.")).toBeTruthy();
});

test("ModelRow words an error without words of its own as the last request, not as a test", () => {
  render(<ModelRow {...baseProps({ page: pageWith({ model: { last_error: "refused" } }) })} />);
  expect(screen.getByText("Last error: The last request failed.")).toBeTruthy();
});

test("the daily cap keeps the focus while it is saved and ignores another change", () => {
  const patch = vi.fn(() => new Promise<never>(() => {}));
  render(<ModelRow {...baseProps({ patch })} />);
  const cap = screen.getByLabelText<HTMLSelectElement>("Daily cap");
  cap.focus();
  fireEvent.change(cap, { target: { value: "1" } });
  expect(cap.disabled).toBe(false);
  expect(cap.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(cap);
  fireEvent.change(cap, { target: { value: "2" } });
  expect(patch).toHaveBeenCalledExactlyOnceWith({ "decision.daily_cap_usd": 1 });
});

test("ModelRow shows no last-error line when there is none", () => {
  render(<ModelRow {...baseProps({ page: pageWith({ model: { last_error: null } }) })} />);
  expect(screen.queryByText(/^Last error:/)).toBeNull();
});

test("ModelRow disables its controls when not writable, with no hint line of its own", () => {
  render(
    <ModelRow {...baseProps({ writable: false, page: pageWith({ model: { key: "saved" } }) })} />,
  );
  openAdvanced();
  expect((screen.getByRole("button", { name: "Get a key" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect((screen.getByRole("button", { name: "Replace" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect((screen.getByRole("button", { name: "Remove" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Test" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByLabelText("Daily cap") as HTMLSelectElement).disabled).toBe(true);
  const compare = within(screen.getByRole("group", { name: "Compare with another model version" }));
  expect((compare.getByRole("radio", { name: "Pinned" }) as HTMLInputElement).disabled).toBe(true);
  expect(screen.queryByText("Settings aren't ready to change right now.")).toBeNull();
});

test("ModelRow's version radios do not patch while not writable, even though jsdom still fires a disabled radio's onChange", () => {
  const patch = vi.fn().mockResolvedValue(undefined);
  render(<ModelRow {...baseProps({ writable: false, patch })} />);
  openAdvanced();
  fireEvent.click(versionGroup().getByRole("radio", { name: "Latest stable" }));
  expect(patch).not.toHaveBeenCalled();
});

test("ModelRow shows the Decision model description", () => {
  render(<ModelRow {...baseProps()} />);
  expect(
    screen.getByText(
      "Optional and paid. A TypeSafe model helps VIKI judge what matters and when to nudge you. Without a key, VIKI uses simple rules: it lists what it notices, with no badges, nudges or alerts. This key is separate from your chat model.",
    ),
  ).toBeTruthy();
});

const MODEL_CHIPS: ReadonlyArray<readonly [PageView["model"]["state"], string]> = [
  ["ready", "Ready"],
  ["rules", "Simple rules"],
  ["no_key", "Simple rules · no key"],
  ["key_rejected", "Key rejected · using rules"],
  ["capped", "Daily cap reached · using rules"],
  ["unreachable", "Can't reach TypeSafe · using rules"],
];

for (const [state, chip] of MODEL_CHIPS) {
  test(`ModelRow's chip reads "${chip}" in the ${state} state`, () => {
    const key = state === "no_key" ? "missing" : "saved";
    render(<ModelRow {...baseProps({ page: pageWith({ model: { key, state } }) })} />);
    expect(screen.getByRole("status").textContent).toBe(chip);
  });
}

test("ModelRow says a stored key can't be opened, and offers Replace and Remove", () => {
  const page = pageWith({ model: { key: "saved", state: "no_key" } });
  render(<ModelRow {...baseProps({ page })} />);
  expect(screen.getByRole("status").textContent).toBe("Simple rules · saved key can't be opened");
  expect(screen.getByText(t("decision_page.model.key_unreadable"))).toBeTruthy();
  expect(screen.queryByText("A key is saved.")).toBeNull();
  expect(screen.getByRole("button", { name: "Replace" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
});

test("ModelRow's Spending shows the cap, its hint and the request rate", () => {
  render(<ModelRow {...baseProps()} />);
  expect(screen.getByRole("heading", { name: "Spending", level: 4 })).toBeTruthy();
  const cap = screen.getByLabelText("Daily cap") as HTMLSelectElement;
  expect(cap.value).toBe("0.5");
  expect([...cap.options].map((option) => option.textContent)).toEqual([
    "$0.10",
    "$0.25",
    "$0.50",
    "$1.00",
    "$2.00",
  ]);
  expect(cap.getAttribute("aria-describedby")).toBe("model-cap-hint");
  expect(document.getElementById("model-cap-hint")?.textContent).toBe(
    "Once today's spend reaches this, VIKI uses simple rules until tomorrow.",
  );
  expect(screen.getByText("VIKI sends at most 10 requests a minute.")).toBeTruthy();
});

test("ModelRow's Daily cap shows $0.50 when the stored cap is not an option", () => {
  render(<ModelRow {...baseProps({ page: pageWith({ today: { cap_usd: 0.33 } }) })} />);
  expect((screen.getByLabelText("Daily cap") as HTMLSelectElement).value).toBe("0.5");
});

test("ModelRow's Daily cap patches decision.daily_cap_usd and refreshes", async () => {
  const patch = vi.fn().mockResolvedValue(undefined);
  const onRefresh = vi.fn();
  render(<ModelRow {...baseProps({ patch, onRefresh })} />);
  fireEvent.change(screen.getByLabelText("Daily cap"), { target: { value: "1" } });
  await waitFor(() => expect(patch).toHaveBeenCalledWith({ "decision.daily_cap_usd": 1 }));
  expect(onRefresh).toHaveBeenCalledTimes(1);
});

test("ModelRow's Daily cap shows an error and does not refresh when patch rejects", async () => {
  const patch = vi.fn().mockRejectedValue(new Error("boom"));
  const onRefresh = vi.fn();
  render(<ModelRow {...baseProps({ patch, onRefresh })} />);
  fireEvent.change(screen.getByLabelText("Daily cap"), { target: { value: "2" } });
  await screen.findByText("Could not save that change. Try again.");
  expect(onRefresh).not.toHaveBeenCalled();
  expect((screen.getByLabelText("Daily cap") as HTMLSelectElement).disabled).toBe(false);
});

test("ModelRow's today line adds the comparison share while comparison requests ran", () => {
  render(
    <ModelRow
      {...baseProps({
        page: pageWith({
          today: { decisions: 1412, model_calls: 1426, shadow_calls: 6, cost_usd: 0.07 },
        }),
      })}
    />,
  );
  expect(
    screen.getByText("Today: 1,412 decisions · 1,426 model requests (6 for comparison) · $0.07"),
  ).toBeTruthy();
});

test("ModelRow's today line names one decision and one request in the singular", () => {
  render(
    <ModelRow
      {...baseProps({
        page: pageWith({
          today: { decisions: 1, model_calls: 1, shadow_calls: 0, cost_usd: 0.02 },
        }),
      })}
    />,
  );
  expect(screen.getByText("Today: 1 decision · 1 model request · $0.02")).toBeTruthy();
});

test("ModelRow's today line has no comparison share without comparison requests", () => {
  render(
    <ModelRow
      {...baseProps({
        page: pageWith({
          today: { decisions: 12, model_calls: 14, shadow_calls: 0, cost_usd: 0.004 },
        }),
      })}
    />,
  );
  expect(screen.getByText("Today: 12 decisions · 14 model requests · < $0.01")).toBeTruthy();
});

test("ModelRow's capped line shows only while today's cap is reached", () => {
  const { rerender } = render(
    <ModelRow {...baseProps({ page: pageWith({ today: { capped: true } }) })} />,
  );
  expect(screen.getByText("Daily cap reached: simple rules until tomorrow.")).toBeTruthy();
  rerender(<ModelRow {...baseProps({ page: pageWith({ today: { capped: false } }) })} />);
  expect(screen.queryByText("Daily cap reached: simple rules until tomorrow.")).toBeNull();
});

test("ModelRow's Advanced disclosure starts closed and is named by its summary", () => {
  render(<ModelRow {...baseProps()} />);
  const details = document.querySelector<HTMLDetailsElement>("#model-body details");
  expect(details?.open).toBe(false);
  expect(details?.querySelector("summary")?.textContent).toBe("Advanced: version and comparison");
});

test("ModelRow's Version options say what each one does", () => {
  render(<ModelRow {...baseProps()} />);
  openAdvanced();
  const version = versionGroup();
  expect(version.getByText("Stays on this version.")).toBeTruthy();
  expect(version.getByText("Follows TypeSafe's latest stable version.")).toBeTruthy();
  expect(version.getByText("Follows TypeSafe's preview version.")).toBeTruthy();
});

function compareGroup() {
  return within(screen.getByRole("group", { name: "Compare with another model version" }));
}

test("the comparison choice defaults to Off and saves decision.shadow", async () => {
  const patch = vi.fn().mockResolvedValue(undefined);
  const onRefresh = vi.fn();
  render(<ModelRow {...baseProps({ patch, onRefresh })} />);
  openAdvanced();
  expect((compareGroup().getByRole("radio", { name: "Off" }) as HTMLInputElement).checked).toBe(
    true,
  );
  fireEvent.click(compareGroup().getByRole("radio", { name: "Latest stable" }));
  await waitFor(() => expect(patch).toHaveBeenCalledWith({ "decision.shadow": "latest" }));
  expect(onRefresh).toHaveBeenCalledTimes(1);
});

test("the comparison choice reflects a saved decision.shadow value", () => {
  render(<ModelRow {...baseProps({ values: { "decision.shadow": "preview" } })} />);
  openAdvanced();
  expect((compareGroup().getByRole("radio", { name: "Preview" }) as HTMLInputElement).checked).toBe(
    true,
  );
});

test("explains the comparison never changes what VIKI decides, and that a stuck TypeSafe pauses live requests too", () => {
  render(<ModelRow {...baseProps()} />);
  openAdvanced();
  expect(
    screen.getByText(
      "Each new decision also goes to this version for comparison. Its answers do not change VIKI's decisions. Each comparison is an extra paid request within your daily cap and the 10-a-minute limit. If TypeSafe rejects your key or says it is busy, VIKI pauses all Decision model requests, including requests to the version in use.",
    ),
  ).toBeTruthy();
});

test("hints that nothing runs in the comparison once the choice matches the version in use", () => {
  render(
    <ModelRow
      {...baseProps({
        page: pageWith({ model: { version: { setting: "pinned", display: "1.14.0" } } }),
        values: { "decision.shadow": "pinned" },
      })}
    />,
  );
  openAdvanced();
  expect(
    screen.getByText("This is the version already in use, so no comparison requests run."),
  ).toBeTruthy();
});

test("shows no hint while the comparison choice differs from the version in use", () => {
  render(
    <ModelRow
      {...baseProps({
        page: pageWith({ model: { version: { setting: "pinned", display: "1.14.0" } } }),
        values: { "decision.shadow": "latest" },
      })}
    />,
  );
  openAdvanced();
  expect(
    screen.queryByText("This is the version already in use, so no comparison requests run."),
  ).toBeNull();
});

test("shows the comparison's own agreement once it is on", () => {
  render(<ModelRow {...baseProps()} />);
  openAdvanced();
  expect(
    screen.getByText(
      "Same attention level as the version in use on 41 of 50 decisions; same item type on 45.",
    ),
  ).toBeTruthy();
});

test("the comparison radios do not patch while not writable, even though jsdom still fires a disabled radio's onChange", () => {
  const patch = vi.fn().mockResolvedValue(undefined);
  render(<ModelRow {...baseProps({ writable: false, patch })} />);
  openAdvanced();
  fireEvent.click(compareGroup().getByRole("radio", { name: "Pinned" }));
  expect(patch).not.toHaveBeenCalled();
});

test("a failed comparison save shows the error line and re-enables the choice", async () => {
  const patch = vi.fn().mockRejectedValue(new Error("boom"));
  render(<ModelRow {...baseProps({ patch })} />);
  openAdvanced();
  fireEvent.click(compareGroup().getByRole("radio", { name: "Latest stable" }));
  await screen.findByText("Could not save. Try again.");
  expect(
    (compareGroup().getByRole("radio", { name: "Latest stable" }) as HTMLInputElement).disabled,
  ).toBe(false);
});

test("PrivacyRow starts with what goes to the Decision model", () => {
  render(<PrivacyRow {...baseProps()} />);
  const intro = screen.getByText(/^The model receives titles/);
  expect(intro.textContent).toContain("Chat messages stay out.");
  expect(intro.textContent).toContain("whole short note");
  const descriptions = screen
    .getAllByRole("radio")
    .map(
      (radio) => document.getElementById(radio.getAttribute("aria-describedby") ?? "")?.textContent,
    );
  expect(descriptions).toEqual([
    expect.stringContaining("Projects/garden.md"),
    expect.stringContaining("Water the seedlings"),
    expect.stringContaining("Move tomatoes outside after the last frost."),
  ]);
  expect(document.querySelector("#privacy-body > :first-child")).toBe(intro);
});

test("PrivacyRow's never-send hint gives an example of a folder and of a tag", () => {
  render(<PrivacyRow {...baseProps()} />);
  expect(document.getElementById("never-send-hint")?.textContent).toBe(
    "Exclude a folder like Private/ or a tag like #personal.",
  );
});

test("PrivacyRow names each Remove button after its entry", () => {
  render(
    <PrivacyRow {...baseProps({ values: { "decision.never_send": '["Private/","#tag"]' } })} />,
  );
  expect(screen.getByRole("button", { name: "Remove Private/" }).textContent).toBe("Remove");
  expect(screen.getByRole("button", { name: "Remove #tag" })).toBeTruthy();
});

test("PrivacyRow's send-level choice shows the three plain labels", () => {
  render(<PrivacyRow {...baseProps()} />);
  expect(screen.getByRole("radio", { name: "Titles only" })).toBeTruthy();
  expect(
    screen.getByRole("radio", { name: "Titles and short excerpts (up to 200 characters)" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("radio", { name: "Titles and sections (up to 2,000 characters)" }),
  ).toBeTruthy();
});

test("PrivacyRow's send-level choice patches decision.send_level", async () => {
  const patch = vi.fn().mockResolvedValue(undefined);
  render(<PrivacyRow {...baseProps({ values: { "decision.send_level": "excerpts" }, patch })} />);
  fireEvent.click(screen.getByRole("radio", { name: "Titles only" }));
  await waitFor(() => expect(patch).toHaveBeenCalledWith({ "decision.send_level": "titles" }));
});

test("PrivacyRow's send-level radios do not patch while not writable", () => {
  const patch = vi.fn().mockResolvedValue(undefined);
  render(<PrivacyRow {...baseProps({ writable: false, patch })} />);
  fireEvent.click(screen.getByRole("radio", { name: "Titles only" }));
  expect(patch).not.toHaveBeenCalled();
});

test("PrivacyRow adds a valid folder entry and saves compact JSON", async () => {
  const patch = vi.fn().mockResolvedValue(undefined);
  render(<PrivacyRow {...baseProps({ values: { "decision.never_send": "[]" }, patch })} />);
  fireEvent.change(screen.getByLabelText("Never send"), { target: { value: "proj/" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(patch).toHaveBeenCalledWith({ "decision.never_send": '["proj/"]' }));
});

test("PrivacyRow accepts a tag starting with # too", async () => {
  const patch = vi.fn().mockResolvedValue(undefined);
  render(<PrivacyRow {...baseProps({ values: { "decision.never_send": "[]" }, patch })} />);
  fireEvent.change(screen.getByLabelText("Never send"), { target: { value: "#private" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await waitFor(() =>
    expect(patch).toHaveBeenCalledWith({ "decision.never_send": '["#private"]' }),
  );
});

test.each([
  ["/Private/", "Start a folder with its name, not with /."],
  ["Private//x/", "A folder path can't have an empty part or .."],
  ["../x/", "A folder path can't have an empty part or .."],
  ["Private/../Other/", "A folder path can't have an empty part or .."],
  ["#my tag", "A tag can't contain spaces."],
  ["# tag", "A tag can't contain spaces."],
  ["#a\u00b4", "A tag can't contain spaces."],
  ["not-a-folder", "Enter a folder ending with / or a tag starting with #."],
  ["Private\u007f/", "Remove control characters from this entry."],
  [`#${"\u{1F512}".repeat(128)}`, "That entry is too long."],
  ["#", "Enter a tag name after #."],
  ["#123", "A tag can't contain only numbers."],
  ["#\uff11\uff12", "A tag can't contain only numbers."],
  ["#one.two", "Use letters, numbers, symbols, _, - or / in a tag."],
  ["#one\uff0etwo", "Use letters, numbers, symbols, _, - or / in a tag."],
] as const)("PrivacyRow explains why Add is disabled for %s", (value, reason) => {
  const patch = vi.fn();
  render(<PrivacyRow {...baseProps({ patch })} />);
  const input = screen.getByLabelText("Never send");
  fireEvent.change(input, { target: { value } });
  const add = screen.getByRole("button", { name: "Add" }) as HTMLButtonElement;
  expect(add.disabled).toBe(true);
  expect(screen.getByText(reason)).toBeTruthy();
  fireEvent.click(add);
  expect(patch).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "" } });
  expect(screen.queryByText(reason)).toBeNull();
});

test.each([
  "Private/Notes/",
  "#My Folder/",
  "#\uff21Bc/Project_1-2",
  "#a+b",
  "#work\u{1F4CC}/notes",
  "#\u{1F469}\u200d\u{1F4BB}",
  `#${"\u{1F512}".repeat(127)}`,
])("PrivacyRow saves a supported folder or inline tag %s", async (value) => {
  const patch = vi.fn().mockResolvedValue(undefined);
  render(<PrivacyRow {...baseProps({ patch })} />);
  fireEvent.change(screen.getByLabelText("Never send"), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(patch).toHaveBeenCalledWith({ "decision.never_send": JSON.stringify([value]) });
  await waitFor(() =>
    expect((screen.getByLabelText("Never send") as HTMLInputElement).value).toBe(""),
  );
});

test.each([
  [" Private/", "Private/"],
  ["\u3000Private/", "Private/"],
  ["Private/ ", "Private/"],
  ["#health ", "#health"],
])("PrivacyRow saves an entry typed as %j without the space around it", (value, saved) => {
  const patch = vi.fn().mockResolvedValue(undefined);
  render(<PrivacyRow {...baseProps({ patch })} />);
  fireEvent.change(screen.getByLabelText("Never send"), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(patch).toHaveBeenCalledWith({ "decision.never_send": JSON.stringify([saved]) });
});

test("PrivacyRow counts the normalized spelling before enforcing the entry limit", () => {
  const patch = vi.fn().mockResolvedValue(undefined);
  render(<PrivacyRow {...baseProps({ patch })} />);
  const value = `#${"e\u0301".repeat(127)}`;
  fireEvent.change(screen.getByLabelText("Never send"), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(patch).toHaveBeenCalledWith({
    "decision.never_send": JSON.stringify([value.normalize("NFC")]),
  });
});

test("PrivacyRow checks the size of the serialized list before adding a folder", () => {
  const list = Array.from({ length: 31 }, (_, i) => `${String(i).padStart(127, "a")}/`);
  render(
    <PrivacyRow {...baseProps({ values: { "decision.never_send": JSON.stringify(list) } })} />,
  );
  fireEvent.change(screen.getByLabelText("Never send"), {
    target: { value: `${'"'.repeat(127)}/` },
  });
  expect((screen.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("That entry is too long.")).toBeTruthy();
});

test("PrivacyRow's Add ignores a duplicate entry", () => {
  render(<PrivacyRow {...baseProps({ values: { "decision.never_send": '["x/"]' } })} />);
  fireEvent.change(screen.getByLabelText("Never send"), { target: { value: "x/" } });
  expect((screen.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("That entry is already on the list.")).toBeTruthy();
});

test("PrivacyRow caps the list at 32 entries", () => {
  const full = JSON.stringify(Array.from({ length: 32 }, (_, i) => `#t${i}`));
  render(<PrivacyRow {...baseProps({ values: { "decision.never_send": full } })} />);
  fireEvent.change(screen.getByLabelText("Never send"), { target: { value: "#new" } });
  expect((screen.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("You've listed the most VIKI allows (32).")).toBeTruthy();
});

test("PrivacyRow removes one entry by saving the list without it", async () => {
  const patch = vi.fn().mockResolvedValue(undefined);
  render(
    <PrivacyRow {...baseProps({ values: { "decision.never_send": '["x/","#tag"]' }, patch })} />,
  );
  const row = screen.getByText("x/").closest("li") as HTMLElement;
  fireEvent.click(row.querySelector("button") as HTMLButtonElement);
  await waitFor(() => expect(patch).toHaveBeenCalledWith({ "decision.never_send": '["#tag"]' }));
});

test("PrivacyRow's damaged never_send: shows the warning, starts the editor empty, and adding an entry replaces the sentinel", async () => {
  const patch = vi.fn().mockResolvedValue(undefined);
  render(
    <PrivacyRow {...baseProps({ values: { "decision.never_send": "!unreadable" }, patch })} />,
  );
  expect(screen.getByText(/Your never-send list could not be read\./)).toBeTruthy();
  expect(screen.queryByRole("listitem")).toBeNull();
  fireEvent.change(screen.getByLabelText("Never send"), { target: { value: "#123" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(patch).not.toHaveBeenCalled();
  expect(screen.getByText("A tag can't contain only numbers.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Never send"), { target: { value: "proj/" } });
  expect(screen.queryByText("A tag can't contain only numbers.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(patch).toHaveBeenCalledWith({ "decision.never_send": '["proj/"]' }));
});

/** A list an older version saved that holds entries the stricter rules refuse. */
function oldList(...entries: string[]) {
  return {
    "decision.never_send": "!unreadable",
    "decision.never_send_saved": JSON.stringify(entries),
  };
}

test("PrivacyRow shows every saved entry of a list it can't use and saves only once each is usable", async () => {
  const patch = vi.fn().mockResolvedValue(undefined);
  const values = oldList("#work.team", "#private", "#1984", "Clients/");
  const { rerender } = render(<PrivacyRow {...baseProps({ values, patch })} />);
  const shown = () => screen.getAllByRole("listitem").map((item) => item.textContent);
  expect(shown()).toEqual([
    "#work.teamVIKI can't use this entry. Use letters, numbers, symbols, _, - or / in a tag.Remove",
    "#privateRemove",
    "#1984VIKI can't use this entry. A tag can't contain only numbers.Remove",
    "Clients/Remove",
  ]);
  expect(
    screen.getByText(
      "VIKI can't use every entry on your never-send list, so it sends nothing to the Decision model. Remove or replace the marked entries, then save the list.",
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/could not be read/)).toBeNull();
  const save = screen.getByRole("button", { name: "Save the list" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);

  // Replace one, remove the other. Nothing is saved, so VIKI sends nothing, until Save.
  fireEvent.change(screen.getByLabelText("Never send"), { target: { value: "#work_team" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect((screen.getByLabelText("Never send") as HTMLInputElement).value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Remove #work.team" }));
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Remove #1984" }));
  expect(shown()).toEqual(["#privateRemove", "Clients/Remove", "#work_teamRemove"]);
  expect(
    screen.getByText("VIKI sends nothing to the Decision model until you save this list."),
  ).toBeTruthy();
  expect(patch).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Never send"), { target: { value: "#later" } });
  fireEvent.click(save);
  const saved = '["#private","Clients/","#work_team"]';
  await waitFor(() => expect(patch).toHaveBeenCalledWith({ "decision.never_send": saved }));

  rerender(<PrivacyRow {...baseProps({ values: { "decision.never_send": saved }, patch })} />);
  expect(shown()).toEqual(["#privateRemove", "Clients/Remove", "#work_teamRemove"]);
  expect((screen.getByLabelText("Never send") as HTMLInputElement).value).toBe("#later");
  expect(screen.queryByRole("button", { name: "Save the list" })).toBeNull();
});

test("PrivacyRow keeps the edited list when its save fails, and drops it once the saved list changes", async () => {
  const patch = vi.fn().mockRejectedValue(new Error("refused"));
  const { rerender } = render(
    <PrivacyRow {...baseProps({ values: oldList("#1984", "#private"), patch })} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove #1984" }));
  fireEvent.click(screen.getByRole("button", { name: "Save the list" }));
  expect(await screen.findByText("Could not save. Try again.")).toBeTruthy();
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  rerender(<PrivacyRow {...baseProps({ values: oldList("#1984", "#x"), patch })} />);
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
});

test("PrivacyRow's list it can't use: read-only while not writable, and Clear still asks first", () => {
  const { rerender } = render(
    <PrivacyRow {...baseProps({ values: oldList("#1984"), writable: false })} />,
  );
  for (const name of ["Remove #1984", "Save the list", "Clear the damaged list"]) {
    expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
  }
  rerender(<PrivacyRow {...baseProps({ values: oldList("#1984") })} />);
  // With every entry removed, only Clear, which says VIKI sends again, saves an empty list.
  fireEvent.click(screen.getByRole("button", { name: "Remove #1984" }));
  expect(
    (screen.getByRole("button", { name: "Save the list" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Clear the damaged list" }));
  expect(screen.getByRole("button", { name: "Clear" })).toBeTruthy();
});

test("PrivacyRow's damaged never_send: Clear the damaged list asks to confirm before saving an empty list", async () => {
  const patch = vi.fn().mockResolvedValue(undefined);
  render(
    <PrivacyRow {...baseProps({ values: { "decision.never_send": "!unreadable" }, patch })} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Clear the damaged list" }));
  expect(
    screen.getByText(
      "VIKI will send titles and excerpts again, with no never-send list. Clear it?",
    ),
  ).toBeTruthy();
  expect(patch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  await waitFor(() => expect(patch).toHaveBeenCalledWith({ "decision.never_send": "[]" }));
});

test("PrivacyRow's damaged never_send: Cancel on the clear confirm saves nothing", () => {
  const patch = vi.fn().mockResolvedValue(undefined);
  render(
    <PrivacyRow {...baseProps({ values: { "decision.never_send": "!unreadable" }, patch })} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Clear the damaged list" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(patch).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Clear the damaged list" })).toBeTruthy();
});

test("PrivacyRow's held-back count renders in words", () => {
  const { rerender } = render(
    <PrivacyRow {...baseProps({ page: pageWith({ privacy: { held_back_today: 0 } }) })} />,
  );
  expect(screen.queryByText("Nothing has been held back today.")).toBeNull();

  rerender(<PrivacyRow {...baseProps({ page: pageWith({ privacy: { held_back_today: 1 } }) })} />);
  expect(
    screen.getByText("Your never-send list held something back from 1 request today."),
  ).toBeTruthy();

  rerender(<PrivacyRow {...baseProps({ page: pageWith({ privacy: { held_back_today: 4 } }) })} />);
  expect(
    screen.getByText("Your never-send list held something back from 4 requests today."),
  ).toBeTruthy();
});

test("PrivacyRow's See the last state sent opens the Context tab", () => {
  const onOpenContext = vi.fn();
  render(<PrivacyRow {...baseProps({ onOpenContext })} />);
  fireEvent.click(screen.getByRole("button", { name: "See the last state sent" }));
  expect(onOpenContext).toHaveBeenCalledTimes(1);
});

test("PrivacyRow disables its controls when not writable, with no hint line of its own", () => {
  render(
    <PrivacyRow {...baseProps({ writable: false, values: { "decision.never_send": '["x/"]' } })} />,
  );
  expect((screen.getByLabelText("Never send") as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
  expect(
    (screen.getByRole("button", { name: "See the last state sent" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  const row = screen.getByText("x/").closest("li") as HTMLElement;
  expect((row.querySelector("button") as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByText("Settings aren't ready to change right now.")).toBeNull();
});

test.each([
  ["titles", "titles only"],
  ["excerpts", "titles and excerpts"],
  ["sections", "titles and sections"],
])(
  "a damaged never-send list at %s sends nothing, and Clear names what will be sent",
  (level, words) => {
    render(
      <PrivacyRow
        {...baseProps({
          values: { "decision.send_level": level, "decision.never_send": "!unreadable" },
        })}
      />,
    );
    expect(screen.getByText("Nothing is sent")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear the damaged list" }));
    expect(screen.getByText(/Clear it\?/).textContent).toBe(
      `VIKI will send ${words} again, with no never-send list. Clear it?`,
    );
  },
);

test("removing a never-send entry keeps what is typed in the box", async () => {
  const patch = vi.fn().mockResolvedValue(undefined);
  render(<PrivacyRow {...baseProps({ values: { "decision.never_send": '["x/"]' }, patch })} />);
  const input = screen.getByLabelText<HTMLInputElement>("Never send");
  fireEvent.change(input, { target: { value: "#personal" } });
  fireEvent.click(screen.getByRole("button", { name: "Remove x/" }));
  await waitFor(() => expect(document.activeElement).toBe(input));
  expect(patch).toHaveBeenCalledOnce();
  expect(input.value).toBe("#personal");
});

test("a confirm line takes focus on Cancel, and Cancel gives it back to the button that asked", () => {
  const page = decisionLoopExamples().page;
  render(
    <ModelRow {...baseProps({ page: { ...page, model: { ...page.model, key: "saved" } } })} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  const cancel = screen.getByRole("button", { name: "Cancel" });
  expect(document.activeElement).toBe(cancel);
  fireEvent.click(cancel);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove" }));
});

test("removing the key drops the old test result and focuses the row's heading", async () => {
  const page = decisionLoopExamples().page;
  render(
    <ModelRow {...baseProps({ page: { ...page, model: { ...page.model, key: "saved" } } })} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Test" }));
  await screen.findByText(/^Answered in/);
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(screen.queryByText(/^Answered in/)).toBeNull());
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Decision model" }));
});

test("clearing the damaged list focuses the row's heading and reads the model state again", async () => {
  const onRefresh = vi.fn();
  render(
    <PrivacyRow {...baseProps({ values: { "decision.never_send": "!unreadable" }, onRefresh })} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Clear the damaged list" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "What leaves this computer" }),
    ),
  );
  expect(onRefresh).toHaveBeenCalledOnce();
});
