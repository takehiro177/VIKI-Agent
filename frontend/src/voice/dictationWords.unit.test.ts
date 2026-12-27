import { expect, test } from "vitest";
import { dictationNotice } from "./dictationWords";

test("a damaged model is repaired in Settings; missing or damaged GPU files point to the CPU", () => {
  expect(dictationNotice("model_mismatch")).toContain("choose Repair");
  for (const code of ["backend_missing", "backend_mismatch"]) {
    expect(dictationNotice(code)).toContain("set Dictation runs on to CPU");
    // The app installs models only.
    expect(dictationNotice(code)).not.toContain("install dictation again");
  }
});

test.each([
  "model_mismatch",
  "backend_missing",
  "backend_mismatch",
  "engine_mismatch",
  "setup_needed",
])("%s points to the installer in Settings", (code) => {
  const notice = dictationNotice(code);
  expect(notice).toContain("Settings › Chat");
  expect(notice).not.toMatch(/scripts\/|uv run/);
});
