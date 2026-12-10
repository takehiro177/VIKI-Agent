// @ts-expect-error no @types/node in this browser-focused tsconfig; see ../../testing/css.ts
import { readdirSync } from "node:fs";
// @ts-expect-error see above
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { AGENT_ICONS, agentIconFiles } from "./agentIcons";

// The folder the build copies as is: frontend/public/logos/agents. tests/test_agent_logos.py ties
// these files to the server's roster, the sources page and README.
// A variable, not `import.meta.url` inline: Vite would turn `new URL(…)` into an asset import.
const here = import.meta.url;
const folder = fileURLToPath(new URL("../../../public/logos/agents/", here));

test("every file the map names is bundled, and every bundled file is in the map", () => {
  const bundled = readdirSync(folder).sort();
  const named = Object.values(AGENT_ICONS)
    .flatMap((files) => [files.light, ...(files.dark ? [files.dark] : [])])
    .sort();
  expect(named).toEqual(bundled);
});

test("files are named after their agent: <id>.<ext>, and <id>-dark.<ext> for a dark file", () => {
  for (const [id, files] of Object.entries(AGENT_ICONS)) {
    expect(files.light).toMatch(new RegExp(`^${id}\\.(svg|png)$`));
    if (files.dark) expect(files.dark).toMatch(new RegExp(`^${id}-dark\\.(svg|png)$`));
  }
});

test("lookup reads own keys only", () => {
  expect(agentIconFiles("codex")).toEqual({ light: "codex.svg" });
  expect(agentIconFiles("shell")).toBeNull();
  expect(agentIconFiles("toString")).toBeNull();
  expect(agentIconFiles("__proto__")).toBeNull();
});
