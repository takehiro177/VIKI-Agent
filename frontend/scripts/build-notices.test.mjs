import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { prodPackages } from "../../desktop/build/licences.mjs";
import { sections } from "./build-notices.mjs";

test("the window's notices list exactly the lockfile's production packages", () => {
  const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
  const notices = readFileSync(
    new URL("../public/THIRD_PARTY_NOTICES.txt", import.meta.url),
    "utf8",
  );
  const listed = sections(notices)
    .filter((section) => !section.handWritten)
    .flatMap((section) => section.names);
  const shipped = prodPackages(lock).map(({ name, version }) => `${name} ${version}`);

  assert.deepEqual([...new Set(listed)].sort(), [...new Set(shipped)].sort());
});
