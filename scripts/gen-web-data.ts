// Regenerates web/lib/generated/*.json from the corridor manifests and the
// engine's state machine. Run after editing either, and commit the result:
//
//   pnpm gen:web-data
//   pnpm gen:web-data -- --check   (CI drift-detection mode; exits 1 if stale)
//
// CI regenerates and fails on any diff (see scripts/web-data.ts).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildWebData, GENERATED_DIR } from "./web-data";

const normalize = (text: string): string => text.replace(/\r\n/g, "\n");

export interface WebDataDriftResult {
  readonly ok: boolean;
  readonly stale: readonly string[];
}

/**
 * Compare generated web data against files currently on disk without writing.
 * Returns `{ ok: true, stale: [] }` when every file matches byte-for-byte (LF-normalized).
 */
export function checkWebDataDrift(
  repoRoot: string,
  outDir: string = join(repoRoot, GENERATED_DIR),
): WebDataDriftResult {
  const stale: string[] = [];
  for (const [name, expected] of Object.entries(buildWebData(repoRoot))) {
    const filePath = join(outDir, name);
    if (!existsSync(filePath)) {
      stale.push(`${GENERATED_DIR}/${name}`);
      continue;
    }
    const actual = readFileSync(filePath, "utf8");
    if (normalize(actual) !== normalize(expected)) {
      stale.push(`${GENERATED_DIR}/${name}`);
    }
  }
  return { ok: stale.length === 0, stale };
}

export function runGenWebData(argv: readonly string[], repoRoot: string): number {
  const checkMode = argv.includes("--check");
  const outDir = join(repoRoot, GENERATED_DIR);

  if (checkMode) {
    const result = checkWebDataDrift(repoRoot, outDir);
    if (!result.ok) {
      for (const file of result.stale) {
        console.error(`stale: ${file}`);
      }
      console.error("Run `pnpm gen:web-data` and commit the updated files.");
      return 1;
    }
    console.log("web data is up to date");
    return 0;
  }

  mkdirSync(outDir, { recursive: true });
  for (const [name, contents] of Object.entries(buildWebData(repoRoot))) {
    writeFileSync(join(outDir, name), contents);
    console.log(`wrote ${GENERATED_DIR}/${name}`);
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = fileURLToPath(new URL("..", import.meta.url));
  process.exitCode = runGenWebData(process.argv.slice(2), repoRoot);
}
