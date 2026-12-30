// Writes public/THIRD_PARTY_NOTICES.txt, the notices the window offers for download, from the
// licence files of the lockfile's production packages. Run it after `npm ci` whenever the
// lockfile's production set changes: `node scripts/build-notices.mjs`.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { licenceFiles, prodPackages } from "../../desktop/build/licences.mjs";

const RULE = "=".repeat(72);
const HEADING = /^={72}\n([\s\S]*?)\n={72}\n/gm;
const PACKAGE_LINE = /^\S+ \d+\.\d+\.\d+\S*$/;

/**
 * The file's sections. A section whose heading is not a list of `name version` lines, such as
 * a bundled typeface, is written by hand and kept as it is.
 * @param {string} notices
 * @returns {{names: string[], body: string, handWritten: boolean}[]}
 */
export function sections(notices) {
  const headings = [...notices.matchAll(HEADING)];
  return headings.map((heading, index) => {
    const names = heading[1].split("\n");
    return {
      names,
      body: notices.slice(heading.index + heading[0].length, headings[index + 1]?.index),
      handWritten: !names.every((line) => PACKAGE_LINE.test(line)),
    };
  });
}

/**
 * The notices for the packages installed under `root`, one section per distinct licence text.
 * @param {string} root a folder holding `package-lock.json` and its installed `node_modules`
 * @param {string} previous today's file, whose hand-written sections are kept
 * @returns {string}
 */
export function buildNotices(root, previous) {
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  const groups = new Map();
  // By name, so that a name sorts before the names it prefixes, then in the lockfile's order.
  const rows = prodPackages(lock).sort(
    (a, b) => (a.name > b.name) - (a.name < b.name) || (a.path > b.path) - (a.path < b.path),
  );
  for (const { path, name, version } of rows) {
    const dir = join(root, path);
    const text = licenceFiles(dir)
      .map((file) => readFileSync(join(dir, file), "utf8"))
      .join("\n\n")
      .replace(/\r\n/g, "\n")
      .replace(/^\n+/, "")
      .trimEnd();
    if (!text) throw new Error(`${name} ${version} ships no licence file`);
    const names = groups.get(text) ?? new Set();
    groups.set(text, names.add(`${name} ${version}`));
  }
  const built = [...groups].map(([text, names]) => ({ names: [...names], body: `\n${text}\n` }));
  const kept = sections(previous).filter((section) => section.handWritten);
  const written = [...built, ...kept].map(
    ({ names, body }) => `${RULE}\n${names.join("\n")}\n${RULE}\n${body.trimEnd()}\n`,
  );
  const preamble = "THIRD-PARTY NOTICES\n\nThird-party components retain their own licenses.\n\n";
  return `${preamble}${written.join("\n\n")}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const file = join(root, "public", "THIRD_PARTY_NOTICES.txt");
  writeFileSync(file, buildNotices(root, readFileSync(file, "utf8")));
}
