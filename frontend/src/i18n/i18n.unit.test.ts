import { describe, expect, it, vi } from "vitest";
import { ShellApiError } from "../clients/app/shellApi";
import { en, type Key, modules } from "./index";
import { errorText, t, tf, tn } from "./t";

/** Every code that gets an `error.<code>` row: HTTP-bearing failures, the client codes, and the
 * readiness fact. `not_found` is deliberately listed once (see `errors.workspaces.ts`'s header
 * comment: the data routes' second `not_found` collides on the same flat code and has no row). */
const SERVER_ERROR_CODES = [
  "unauthorized",
  "forbidden_origin",
  "invalid_representation",
  "invalid_body",
  "too_large",
  "intake_timeout",
  "disconnected",
  "overloaded",
  "invalid_input",
  "busy",
  "unavailable",
  "corrupt",
  "recovery_required",
  "incompatible",
  "unsafe_path",
  "insecure_permissions",
  "timeout",
  "network_error",
  "invalid_response",
  "http_error",
  "invalid_settings",
  "settings_too_large",
  "read_only",
  "stale_revision",
  "command_conflict",
  "invalid_path",
  "invalid_name",
  "not_found",
  "not_directory",
  "invalid_transition",
  "denied_location",
  "protected_overlap",
  "protected_root",
  "unknown_workspace",
  "destination_not_empty",
  "overlaps_registration",
  "registered_folder_gone",
  "case_collision",
  "acknowledgement_required",
  "root_unavailable",
  "not_app_created",
  "unsupported_location",
  "unsupported",
  "check_in_progress",
  "invalid_kind",
  "invalid_include",
  "denied_destination",
  "preview_expired",
  "exists",
  "invalid_format",
  "unsupported_format",
  "invalid_selection",
  "invalid_id",
  "invalid_confirmation",
  "invalid_categories",
] as const;

const RESET_REASON_CODES = [
  "in_use",
  "read_only",
  "not_deleted",
  "unknown_category",
  "generic",
] as const;

/** The 5 settings + 8 workspaces field codes. */
const FIELD_CODES = [
  "unknown_key",
  "not_allowed",
  "too_long",
  "invalid_type",
  "control_characters",
  "invalid_path",
  "invalid_name",
  "denied_location",
  "unsupported_location",
  "overlaps_registration",
  "protected_overlap",
  "case_collision",
  "destination_not_empty",
] as const;

const UNSUPPORTED_LOCATION_REASONS = [
  "mount_point",
  "mount_point_posix",
  "cloud_sync",
  "drive_type",
  "no_identity",
  "network",
];

/** Every `reason.*` `commandFor` can return. */
const COMMAND_FOR_REASONS = [
  "reason.provider_not_ready",
  "reason.recovery",
  "reason.recovery_no_export",
  "reason.storage_not_ready",
  "reason.no_workspaces",
  "reason.check_running",
  "reason.cli_not_ready",
];

describe("the catalog is English only and the fallback is visible", () => {
  it("every module holds one English table and nothing else", () => {
    for (const [name, catalog] of Object.entries(modules)) {
      expect(Object.keys(catalog), name).toEqual(["en"]);
    }
  });

  it("t falls back to the key itself for a key with no row", () => {
    // A `Key`-typed call can never bypass the catalog; this simulates the one case the design
    // calls "never in typed code" by going around the type system, exactly like a corrupted or
    // future server code would.
    expect(t("nothing.like.a.real.key" as Key)).toBe("nothing.like.a.real.key");
  });

  it("t reads the English table", () => {
    expect(t("common.button.close" as Key)).toBe(en["common.button.close" as Key]);
  });
});

describe("no duplicate key across modules", () => {
  it("the merged catalog has as many keys as the sum of every module's own keys", () => {
    const sum = Object.values(modules).reduce(
      (total, catalog) => total + Object.keys(catalog.en).length,
      0,
    );
    expect(Object.keys(en)).toHaveLength(sum);
  });
});

describe("every server error code resolves", () => {
  it.each(SERVER_ERROR_CODES)("error.%s has a row", (code) => {
    const key = `error.${code}` as Key;
    expect(en[key]).toBeTruthy();
  });

  it.each(RESET_REASON_CODES)("error.reset.%s has a row", (reason) => {
    const key = `error.reset.${reason}` as Key;
    expect(en[key]).toBeTruthy();
  });

  it("error.import.newer_format has a row", () => {
    expect(en["error.import.newer_format"]).toBeTruthy();
  });

  it.each(FIELD_CODES)("field.%s has a row", (code) => {
    const key = `field.${code}` as Key;
    expect(en[key]).toBeTruthy();
  });

  it.each(UNSUPPORTED_LOCATION_REASONS)("field.unsupported_location.%s has a row", (reason) => {
    const key = `field.unsupported_location.${reason}` as Key;
    expect(en[key]).toBeTruthy();
  });

  it("the two admissible reasons have a row", () => {
    for (const reason of ["protected_root", "root_unavailable"]) {
      const key = `workspaces.admissible.${reason}` as Key;
      expect(en[key]).toBeTruthy();
    }
  });

  it("all seven provider problems have a row", () => {
    for (const code of [
      "not_found",
      "batch_shim",
      "config_dir_override",
      "api_key_helper",
      "billing_env_key",
      "federation_profile",
      "other",
    ]) {
      const key = `providers.problem.${code}` as Key;
      expect(en[key]).toBeTruthy();
    }
  });
});

describe("every reason.* commandFor can return exists", () => {
  it.each(COMMAND_FOR_REASONS)("%s has a row", (key) => {
    expect(en[key as Key]).toBeTruthy();
  });
});

describe("every CommandId has a cmd.<id> row", () => {
  const COMMAND_IDS = [
    "session.new",
    "search.conversations",
    "workspace.create",
    "workspace.open",
    "workspace.later",
    "workspace.select",
    "settings.open",
    "settings.search",
    "diagnostics.open",
    "diagnostics.check",
    "data.open",
    "data.export_diagnostics",
    "data.import_settings",
    "data.reset",
    "provider.setup",
  ];

  it.each(COMMAND_IDS)("cmd.%s has a row", (id) => {
    const key = `cmd.${id}` as Key;
    expect(en[key]).toBeTruthy();
  });
});

describe("tf substitutes", () => {
  it("keeps interpolated text in another script, or shaped like markup, exactly as given", () => {
    const content = "日本語 <b>そのまま</b>";
    expect(tf("error.unknown", { code: content })).toBe(`Could not complete: ${content}`);
  });

  it("replaces a {name} placeholder with the given value", () => {
    expect(tf("error.unknown" as Key, { code: "weird_code" })).toBe(
      "Could not complete: weird_code",
    );
  });

  it("leaves an unmatched placeholder untouched rather than guessing", () => {
    expect(tf("error.acknowledgement_required" as Key, {})).toContain("{required}");
  });
});

describe("tn", () => {
  it("reads the .one row for a count of one and the plain row otherwise", () => {
    expect(tn("data.location.count", 1, { count: 1 })).toBe("1 file");
    expect(tn("data.location.count", 2, { count: 2 })).toBe("2 files");
    expect(tn("data.location.count", 0, { count: 0 })).toBe("0 files");
  });
});

describe("a counted noun has a singular row", () => {
  const COUNTED =
    /\{\w+\} (?:(?:more|new|model|task|vault|ignored|uncommitted|finished|matching|other) )*(?:Bots|bytes|calls|cards|changes|chats|commits|conflicts|days|decisions|entries|files|folders|lessons|minutes|notes|projects|records|reports|results|sessions|settings|suggestions|tasks|threads|times|tokens|topics|turns|wordings|worktrees)\b/;
  /** Rows whose number is never 1, or whose singular row has another name. */
  const NEVER_ONE: readonly string[] = [
    // A list of two or more tasks is what offers these.
    "bots.tasks.offer",
    "bots.tasks.send",
    "bots.tasks.started",
    "bots.tasks.partial",
    // Once and twice have their own words; lessons has `bots.lessons.one`.
    "bots.home.result.sentMany",
    "bots.lessons.count",
    "kanban.needs.sent",
    "settings.bots.open_project",
    // Fixed limits of the app.
    "botUsage.notes.coverage",
    "decision_page.data.kind.decisions.limit",
    "decision_page.data.kind.suggestions.limit",
    "decision_page.data.kind.proposals.limit",
    "kanban.unread.cap",
    "work_tab.changes.cut",
    "work_tab.commits.cut",
    "bots.learning.taintedCut",
    // Bytes, and token totals of a whole request.
    "error.settings_too_large",
    "botUsage.notes.avgContext",
    "decision_page.data.detail.cost",
    // Today and yesterday have their own words.
    "kanban.card.updated_days",
    // More files than names means two or more.
    "worktrees.outside.ignored_more",
    // VaultSectionPage picks `vault.count.note` and `vault.count.at_least_one`.
    "vault.count.notes",
    "vault.count.at_least",
    // Every button shows eight topics first, so the total is nine or more.
    "decision_page.data.topics.show_all",
    // These placeholders name agents.
    "bots.files.partial.agent_chats",
    "chat.agent.send.text_only",
  ];

  it("has a .one or _one twin for every other counted row", () => {
    const rows = en as Record<string, string>;
    const missing = Object.keys(rows).filter((key) => {
      const base = key.replace(/[._](many|other)$/, "");
      return (
        COUNTED.test(rows[key] ?? "") &&
        !NEVER_ONE.includes(key) &&
        !(`${base}.one` in rows) &&
        !(`${base}_one` in rows)
      );
    });
    expect(missing).toEqual([]);
  });
});

describe("errorText", () => {
  it("renders the catalog row for a known code", () => {
    const error = new ShellApiError(503, "busy");
    expect(errorText(error)).toBe(t("error.busy" as Key));
  });

  it("renders the generic fallback, with the code substituted in, for an unknown code", () => {
    const error = new ShellApiError(500, "a_code_with_no_catalog_row");
    expect(errorText(error)).toBe("Could not complete: a_code_with_no_catalog_row");
  });

  it("fills in {current_bytes} from extra for a 413 settings_too_large, no braces left", () => {
    const error = new ShellApiError(413, "settings_too_large", { extra: { current_bytes: 9001 } });
    const text = errorText(error);
    expect(text).toBe("The settings document is too large (9001 bytes).");
    expect(text).not.toContain("{");
    expect(text).not.toContain("}");
  });

  it("fills in {required} from extra for a 409 acknowledgement_required, no braces left", () => {
    const error = new ShellApiError(409, "acknowledgement_required", {
      extra: { required: ["instructions_present", "hooks_present"] },
    });
    const text = errorText(error);
    expect(text).toContain("instructions_present");
    expect(text).toContain("hooks_present");
    expect(text).not.toContain("{");
    expect(text).not.toContain("}");
  });

  it("a protected vault in the Recycle Bin is not offered as a place to open", () => {
    const error = new ShellApiError(503, "protected_moved", {
      extra: { name: "Private", path: "X", in_bin: true },
    });
    expect(errorText(error)).toBe(tf("error.protected_moved_in_bin" as Key, { name: "Private" }));
  });

  it("a row with no placeholder ignores extra entirely", () => {
    const error = new ShellApiError(503, "busy", { extra: { unrelated: "value" } });
    expect(errorText(error)).toBe(t("error.busy" as Key));
  });
});

describe("the two storage recovery codes", () => {
  it("invalid_legacy and invalid_preferences resolve through errorText", () => {
    for (const code of ["invalid_legacy", "invalid_preferences"]) {
      const key = `error.${code}` as Key;
      expect(en[key]).toBeTruthy();
      expect(errorText(new ShellApiError(503, code))).toBe(en[key]);
    }
  });
});

describe("the module graph has no cycle", () => {
  it("loading a catalog module before index.ts does not throw a TDZ ReferenceError", async () => {
    // A fresh module graph whose first import is a catalog module, not index.ts or t.ts -
    // exactly how a view's own component reaches its catalog. `errors.common.ts` stands for
    // every catalog module: like them, it imports `defineCatalog` from the dependency-free
    // `./defineCatalog`.
    vi.resetModules();
    const direct = await import("./errors.common");
    expect(Object.keys(direct.catalog.en).length).toBeGreaterThan(0);
    const indexModule = await import("./index");
    expect(indexModule.en["error.busy" as Key]).toBe(direct.catalog.en["error.busy"]);
  });

  it("defineCatalog.ts, the shared dependency, imports nothing", async () => {
    vi.resetModules();
    const mod = await import("./defineCatalog");
    expect(typeof mod.defineCatalog).toBe("function");
  });
});

describe("no catalog value contains a path or a token-shaped string", () => {
  const PATH_LIKE = /[a-zA-Z]:\\|\/[a-z]+\//;
  const TOKEN_LIKE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  // Built from parts so this file never spells the profile prefix the hygiene guard bans.
  const PROFILE_PREFIX = new RegExp(["c:", "users"].join("\\\\"), "i");

  it("has no path-shaped or token-shaped value", () => {
    for (const [key, value] of Object.entries(en)) {
      expect(PATH_LIKE.test(value), `en["${key}"] looks like a path: ${value}`).toBe(false);
      expect(TOKEN_LIKE.test(value), `en["${key}"] looks like a token: ${value}`).toBe(false);
      expect(PROFILE_PREFIX.test(value), `en["${key}"] names a user's profile: ${value}`).toBe(
        false,
      );
    }
  });
});
