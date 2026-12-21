import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { liveness, loadCorridor } from "@corridor/manifest";
import { CATALOG_PATH, loadAllCorridors, renderCatalog } from "../scripts/corridor-catalog";

export const MAX_VERIFIED_AGE_DAYS = 45;
const CORRIDORS_DIR = fileURLToPath(new URL("../corridors/", import.meta.url));
const FILENAME_ID_EXCEPTIONS: Record<string, string> = {
  "reference.corridor.yaml": "reference-testnet",
};
const DAY_MS = 24 * 60 * 60 * 1000;

export function isVerifiedDateFresh(verifiedAt: string, today = new Date()): boolean {
  const verifiedAtMs = Date.parse(`${verifiedAt}T00:00:00.000Z`);
  if (
    !Number.isFinite(verifiedAtMs) ||
    new Date(verifiedAtMs).toISOString().slice(0, 10) !== verifiedAt ||
    !Number.isFinite(today.getTime())
  ) {
    return false;
  }

  const todayMs = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const ageDays = (todayMs - verifiedAtMs) / DAY_MS;
  return ageDays >= 0 && ageDays <= MAX_VERIFIED_AGE_DAYS;
}

describe("corridor manifests", () => {
  it("loads every YAML manifest with a unique ID and a matching filename", () => {
    const filenames = readdirSync(CORRIDORS_DIR).filter((filename) =>
      filename.endsWith(".yaml"),
    );
    expect(filenames.length).toBeGreaterThan(0);

    const ids = new Set<string>();
    for (const filename of filenames) {
      expect(filename, `${filename} must use the .corridor.yaml suffix`).toMatch(
        /\.corridor\.yaml$/,
      );

      const loaded = loadCorridor(join(CORRIDORS_DIR, filename));
      expect(
        loaded.ok,
        `${filename} must load: ${loaded.ok ? "" : loaded.error.message}`,
      ).toBe(true);
      if (!loaded.ok) continue;

      const expectedId =
        FILENAME_ID_EXCEPTIONS[filename] ?? filename.slice(0, -".corridor.yaml".length);
      expect(loaded.value.id, `${filename} must match its manifest ID`).toBe(expectedId);
      expect(ids.has(loaded.value.id), `duplicate corridor ID: ${loaded.value.id}`).toBe(
        false,
      );
      ids.add(loaded.value.id);

      const today = new Date();
      if (
        loaded.value.settlement.network === "public" &&
        liveness(loaded.value, today).state === "verified"
      ) {
        const verifiedAt = loaded.value.dest.endpoints.endpoints_verified_at;
        expect(
          verifiedAt !== undefined && isVerifiedDateFresh(verifiedAt, today),
          `${filename} has stale or missing endpoints_verified_at; re-probe the destination and refresh the date`,
        ).toBe(true);
      }
    }
  });

  it("accepts verified dates through the age limit and rejects stale or future dates", () => {
    const today = new Date("2026-10-18T12:00:00.000Z");

    expect(isVerifiedDateFresh("2026-09-03", today)).toBe(true);
    expect(isVerifiedDateFresh("2026-09-02", today)).toBe(false);
    expect(isVerifiedDateFresh("2026-10-19", today)).toBe(false);
    expect(isVerifiedDateFresh("2026-02-30", today)).toBe(false);
  });
});

describe("corridor catalog", () => {
  const repoRoot = fileURLToPath(new URL("../", import.meta.url));

  it("matches corridors/README.md byte-for-byte; run `pnpm corridors:catalog` after a manifest change", () => {
    const committed = readFileSync(join(repoRoot, CATALOG_PATH), "utf8");
    expect(renderCatalog(loadAllCorridors(repoRoot))).toBe(committed);
  });

  it("lists every manifest once, ordered by id, regardless of load order", () => {
    const corridors = loadAllCorridors(repoRoot);
    const forward = renderCatalog(corridors);
    expect(renderCatalog([...corridors].reverse())).toBe(forward);
    const ids = [...forward.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]);
    expect(ids).toEqual([...corridors.map((c) => c.id)].sort());
  });
});

describe("manifest migration linter — deprecated field detection (#1017)", () => {
  it("reports zero deprecation warnings across all bundled corridors/*.corridor.yaml", async () => {
    const { readdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { detectDeprecatedManifestFields, loadCorridor } =
      await import("@corridor/manifest");

    const files = readdirSync("corridors").filter((f) => f.endsWith(".corridor.yaml"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const loaded = loadCorridor(join("corridors", file));
      expect(loaded.ok, file).toBe(true);
      if (loaded.ok) {
        expect(detectDeprecatedManifestFields(loaded.value), file).toEqual([]);
      }
    }
  });

  it("flags deprecated fields with exact replacements and exits 1 under --strict", async () => {
    const { detectDeprecatedManifestFields } = await import("@corridor/manifest");
    const { evaluateManifestDeprecations } = await import("../packages/cli/src/lint");

    const warnings = detectDeprecatedManifestFields({
      dest: { endpoints: { sep31_url: "https://a.example/sep31" } },
      settlement: { asset: "USDC" },
    });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]?.replacement).toBe("dest.endpoints.transfer_server_sep31");
    expect(warnings[1]?.replacement).toBe("settlement.bridge_asset");

    expect(evaluateManifestDeprecations(warnings, { strict: false }).exitCode).toBe(0);
    const strictRes = evaluateManifestDeprecations(warnings, { strict: true });
    expect(strictRes.exitCode).toBe(1);
    expect(strictRes.output).toContain("dest.endpoints.transfer_server_sep31");
  });

  it("prints deprecation warnings in `corridor lint` and exits 1 with --strict", async () => {
    const { spawnSync } = await import("node:child_process");
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { createRequire } = await import("node:module");
    const tsxCli = createRequire(import.meta.url).resolve("tsx/cli");

    const dir = mkdtempSync(join(tmpdir(), "lint-1017-"));
    try {
      const file = join(dir, "deprecated.corridor.yaml");
      writeFileSync(
        file,
        [
          "id: deprecated-lane",
          "source:",
          "  name: Source",
          "  asset: USDC",
          "  endpoints:",
          "    home_domain: source.example",
          "dest:",
          "  name: Dest",
          "  asset: iso4217:USD",
          "  endpoints:",
          "    home_domain: dest.example",
          "    sep31_url: https://dest.example/sep31",
          "fx:",
          "  path: [USDC, USD]",
          "  who_holds_risk: receiving_anchor",
          "compliance:",
          "  source_jurisdiction: US",
          "  dest_jurisdiction: US",
          "settlement:",
          "  bridge_asset: USDC",
          "  network: testnet",
          "  asset_issuer: GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
          "recovery:",
          "  max_retries: 2",
          "",
        ].join("\n"),
      );

      const nonStrict = spawnSync(
        process.execPath,
        [tsxCli, "packages/cli/src/index.ts", "lint", file],
        {
          encoding: "utf8",
        },
      );
      expect(nonStrict.status, nonStrict.stderr).toBe(0);
      expect(nonStrict.stderr).toContain("dest.endpoints.sep31_url");
      expect(nonStrict.stderr).toContain("dest.endpoints.transfer_server_sep31");

      const strict = spawnSync(
        process.execPath,
        [tsxCli, "packages/cli/src/index.ts", "lint", "--strict", file],
        { encoding: "utf8" },
      );
      expect(strict.status).toBe(1);
      expect(strict.stderr).toContain("dest.endpoints.transfer_server_sep31");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
