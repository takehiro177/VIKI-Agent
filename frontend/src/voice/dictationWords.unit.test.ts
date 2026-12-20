import { expect, test } from "vitest";
import { dictationNotice } from "./dictationWords";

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
