import { describe, expect, test } from "vitest";
import { REFUSAL_CODES } from "../state/terminals";
import { en, type Key } from "./index";
import { t } from "./t";

describe("terminals catalog", () => {
  test("there are 14 refusal codes and each has a terminals.refusal row", () => {
    expect(REFUSAL_CODES.size).toBe(14);
    for (const code of REFUSAL_CODES) {
      const key = `terminals.refusal.${code}` as Key;
      expect(key in en, key).toBe(true);
      expect(t(key).length).toBeGreaterThan(0);
    }
  });

  test("the cap sentence names ended terminals", () => {
    expect(t("terminals.refusal.terminal_limit")).toBe(
      "16 terminals are open, the most VIKI Agent keeps at once, ended ones included. End or close one you no longer need, then try again.",
    );
  });

  test("an idle terminal reads Ready on its tab dot and on its Live now row", () => {
    expect(t("terminals.state.idle")).toBe("Ready");
    expect(t("terminals.line.ready")).toBe(t("terminals.state.idle"));
  });

  test("rows the New menu and Live now use", () => {
    expect(t("terminals.end")).toBe("End terminal");
    expect(t("terminals.run_in")).toBe("Run in: {place}");
    expect(t("terminals.starting_in")).toBe("Starting {program} in {place}…");
    expect(t("terminals.open_workspaces")).toBe("Open Workspaces and Vault");
    expect(t("terminals.title")).toBe("Terminals");
  });
});
