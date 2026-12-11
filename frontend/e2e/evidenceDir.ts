// This test-local Node API is outside the shared harness's small node.d.ts contract.
// @ts-expect-error test-local Node API
import { readdir, unlink } from "node:fs/promises";

/**
 * Where a failed browser test leaves its evidence (see evidence.ts). `VIKI_E2E_EVIDENCE` moves it:
 * Docker points it into the container's report folder. Read per call, so a test can point it at a
 * temp folder.
 */
export function evidenceDir(): string {
  return process.env.VIKI_E2E_EVIDENCE || "test-results/e2e-evidence";
}

/**
 * Start-of-run emptying, so a run's folder holds only that run's failures.
 *
 * The folder comes from an environment variable and this deletes, so it is narrow: the folder's
 * own name must be exactly `e2e-evidence` or `e2e-evidence-rerun` (the default and Docker's
 * names), and only regular `.png` and `.json` files directly in it go. Nothing recurses; links,
 * folders and every other file stay. A missing folder is fine.
 */
export async function emptyEvidenceDir(dir: string): Promise<void> {
  const name = dir.split(/[\\/]/).filter(Boolean).pop() ?? "";
  if (name !== "e2e-evidence" && name !== "e2e-evidence-rerun") return;
  try {
    const entries: { name: string; isFile(): boolean }[] = await readdir(dir, {
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (entry.isFile() && /\.(png|json)$/.test(entry.name)) await unlink(`${dir}/${entry.name}`);
    }
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return;
    console.error(`e2e evidence: could not empty ${dir}: ${String(error).slice(0, 300)}`);
  }
}

/** Vitest `globalSetup`: runs once per e2e run, before any file. */
export default async function setup(): Promise<void> {
  await emptyEvidenceDir(evidenceDir());
}
