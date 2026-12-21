import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ALL_STATES } from "@corridor/engine";
import { parseCorridorYaml, stringifyYaml } from "@corridor/manifest";
import { buildWebData, GENERATED_DIR } from "../scripts/web-data";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

describe("web/ generated data", () => {
  it("is up to date with the manifests and the engine (run `pnpm gen:web-data`)", () => {
    for (const [name, contents] of Object.entries(buildWebData(repoRoot))) {
      // Compare ignoring CRLF so a Windows checkout with autocrlf still passes.
      const committed = readFileSync(join(repoRoot, GENERATED_DIR, name), "utf8");
      expect(committed.replace(/\r\n/g, "\n"), name).toBe(contents);
    }
  });

  it("carries every engine state", () => {
    const { states } = JSON.parse(buildWebData(repoRoot)["states.json"]) as {
      states: string[];
    };
    expect(states).toEqual([...ALL_STATES]);
    expect(states).toHaveLength(17);
  });

  it("round-trips every bundled corridor through yaml stringify and parseCorridorYaml (#1043)", () => {
    const corridors = JSON.parse(buildWebData(repoRoot)["corridors.json"]) as unknown[];
    expect(corridors.length).toBeGreaterThan(0);
    for (const corridor of corridors) {
      const yaml = stringifyYaml(corridor);
      const parsed = parseCorridorYaml(yaml);
      expect(parsed.ok, parsed.ok ? "" : parsed.error.message).toBe(true);
    }
  });
});

describe("gen-web-data --check drift detection (#1035)", () => {
  it("reports ok when generated files match and flags stale or missing files", async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const { buildWebData } = await import("../scripts/web-data");
    const { checkWebDataDrift } = await import("../scripts/gen-web-data");

    const repoRoot = fileURLToPath(new URL("..", import.meta.url));
    const tempOut = mkdtempSync(join(tmpdir(), "web-data-check-"));
    try {
      // Missing files -> stale
      const missing = checkWebDataDrift(repoRoot, tempOut);
      expect(missing.ok).toBe(false);
      expect(missing.stale.length).toBeGreaterThan(0);

      // Write fresh generated files -> ok
      const generated = buildWebData(repoRoot);
      for (const [name, contents] of Object.entries(generated)) {
        writeFileSync(join(tempOut, name), contents);
      }
      const fresh = checkWebDataDrift(repoRoot, tempOut);
      expect(fresh).toEqual({ ok: true, stale: [] });

      // Mutate one file -> flagged as stale
      const firstName = Object.keys(generated)[0]!;
      writeFileSync(join(tempOut, firstName), '{"drifted": true}\n');
      const drifted = checkWebDataDrift(repoRoot, tempOut);
      expect(drifted.ok).toBe(false);
      expect(drifted.stale.some((f) => f.endsWith(firstName))).toBe(true);
    } finally {
      rmSync(tempOut, { recursive: true, force: true });
    }
  });
});
