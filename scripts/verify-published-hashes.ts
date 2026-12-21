// Re-reads every transaction hash the docs and run history publish (#954).
//
//   pnpm verify:hashes
//
// Scans the root and docs/ Markdown, contracts/deployments.json, and any JSON in
// docs/ or web/lib/generated/ (the nightly run history, and a receipts history
// once one is published there). Read-only; needs no key.
//
// Exits 1 when a hash is missing from Horizon, is cut off, or could not be
// checked after retries: a claim nobody could verify is not a verified claim.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkAll, scanFiles } from "./published-hashes.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

const under = (dir: string, extension: RegExp, recursive = true): string[] =>
  readdirSync(join(repoRoot, dir), { recursive, encoding: "utf8" })
    .filter((name) => extension.test(name))
    .map((name) => join(dir, name).replaceAll("\\", "/"))
    .sort();

const paths = [
  ...under(".", /\.md$/, false),
  ...under("docs", /\.(md|json)$/),
  "contracts/deployments.json",
  ...under("web/lib/generated", /\.json$/),
];

const scan = scanFiles(
  paths.map((path) => ({ path, text: readFileSync(join(repoRoot, path), "utf8") })),
);
const problems = scan.malformed.map(
  ({ value, source }) => `not a transaction hash: "${value}" (${source})`,
);
// The repository does publish hashes, so finding none means the scan broke.
if (scan.hashes.length === 0) problems.push("found no published transaction hashes to check");

for (const { value, source } of scan.unlabelled) {
  console.log(`- not checked, no "tx" or "transaction" label: ${value} (${source})`);
}

for (const { entry, result } of await checkAll(scan.hashes)) {
  const where = `${entry.hash} on ${entry.network} (${entry.sources.join(", ")})`;
  if (result.status === "missing") problems.push(`missing from Horizon: ${where}`);
  else if (result.status === "unchecked") {
    problems.push(`could not be checked, ${result.reason}: ${where}`);
  } else if (!result.successful) {
    // On chain, so not missing: a receipt for a failed transfer is still a receipt.
    console.log(`- on chain as a FAILED transaction, ledger ${result.ledger}: ${where}`);
  }
}

if (problems.length > 0) {
  const prefix = process.env.GITHUB_ACTIONS === "true" ? "::error::" : "✗ ";
  for (const problem of problems) console.error(`${prefix}${problem}`);
  process.exitCode = 1;
} else {
  console.log(`✓ all ${scan.hashes.length} published transaction hashes are on chain`);
}
