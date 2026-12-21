// corridor diff — what changed between two versions of a manifest, by meaning.
//
// Both files go through loadCorridor and the PARSED corridors are compared, so
// comments, key order, spelled-out defaults and the legacy flat SEP-31 shape
// (no dest.protocol) are not changes. Each field that did change falls in one of
// three categories:
//
//   security-critical  where money goes and who is trusted on the way
//   pricing/limits     how much may move, at what rate, and when a lane stops
//   metadata           names and notes
//
// A field this file does not know is security-critical until someone classifies
// it: a new schema field must not slip through a review labelled "metadata".

import type { Corridor } from "@corridor/manifest";

export const CHANGE_CATEGORIES = ["security-critical", "pricing/limits", "metadata"] as const;
export type ChangeCategory = (typeof CHANGE_CATEGORIES)[number];

export interface CorridorChange {
  /** Dotted path in the parsed manifest, e.g. `dest.endpoints.home_domain`. */
  readonly path: string;
  readonly category: ChangeCategory;
  /** Absent when the field was added. */
  readonly before?: unknown;
  /** Absent when the field was removed. */
  readonly after?: unknown;
}

const METADATA_PATHS: ReadonlySet<string> = new Set([
  "id",
  "status_note",
  "source.name",
  "dest.name",
  "dest.country",
  "dest.third_party_payout_note",
]);

/** `proof` is here because a valid one lifts the canary cap on what a lane may pay. */
const PRICING_SECTIONS: ReadonlySet<string> = new Set(["fx", "limits", "recovery", "proof"]);

export function categorize(path: string): ChangeCategory {
  if (METADATA_PATHS.has(path)) return "metadata";
  if (PRICING_SECTIONS.has(path.split(".")[0] ?? "")) return "pricing/limits";
  return "security-critical";
}

/** Every leaf of a parsed manifest by dotted path. An array is one leaf: its order matters. */
function leaves(
  value: unknown,
  prefix = "",
  out = new Map<string, unknown>(),
): Map<string, unknown> {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, child] of Object.entries(value)) {
      leaves(child, prefix ? `${prefix}.${key}` : key, out);
    }
  } else if (value !== undefined) {
    out.set(prefix, value);
  }
  return out;
}

/** Changed fields, most serious category first, then by path. */
export function diffCorridors(before: Corridor, after: Corridor): CorridorChange[] {
  const old = leaves(before);
  const now = leaves(after);
  const changes: CorridorChange[] = [];
  for (const path of [...new Set([...old.keys(), ...now.keys()])].sort()) {
    if (JSON.stringify(old.get(path)) === JSON.stringify(now.get(path))) continue;
    changes.push({
      path,
      category: categorize(path),
      ...(old.has(path) ? { before: old.get(path) } : {}),
      ...(now.has(path) ? { after: now.get(path) } : {}),
    });
  }
  return CHANGE_CATEGORIES.flatMap((c) => changes.filter((change) => change.category === c));
}

export function hasCriticalChange(changes: readonly CorridorChange[]): boolean {
  return changes.some((c) => c.category === "security-critical");
}

export function formatCorridorDiff(changes: readonly CorridorChange[]): string {
  if (changes.length === 0) return "no semantic changes";
  const show = (v: unknown) => (v === undefined ? "(unset)" : JSON.stringify(v));
  return CHANGE_CATEGORIES.flatMap((category) => {
    const inCategory = changes.filter((c) => c.category === category);
    if (inCategory.length === 0) return [];
    return [
      `${category} (${inCategory.length})`,
      ...inCategory.map((c) => `  ${c.path}: ${show(c.before)} -> ${show(c.after)}`),
    ];
  }).join("\n");
}
