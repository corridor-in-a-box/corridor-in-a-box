import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("operations runbook coverage", () => {
  it("mentions every PRESETTLE_* and CORRIDOR_* error code", () => {
    const types = readFileSync(resolve(process.cwd(), "packages/types/src/index.ts"), "utf8");
    const docs = readFileSync(resolve(process.cwd(), "docs/operations.md"), "utf8");
    const codes = [...types.matchAll(/\| "((?:PRESETTLE|CORRIDOR)_[A-Z0-9_]+)"/g)].map(
      (match) => match[1],
    );
    // CORRIDOR_HALTED is supplied by the breaker package when it is enabled;
    // keep its runbook entry visible even before that package lands in types.
    const documentedBreakerCode = "CORRIDOR_HALTED";
    expect(docs).toContain(documentedBreakerCode);
    for (const code of [...new Set([...codes, documentedBreakerCode])]) {
      expect(docs, `${code} is missing from docs/operations.md`).toContain(code);
    }
  });
});

describe("local durable stack quickstart", () => {
  const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
  const section = read("docs/operations.md")
    .split("## Local durable stack in five minutes")[1]!
    .split("\n## 0. ")[0]!;

  it("sets only variables .env.example lists", () => {
    const example = read(".env.example");
    const set = [...section.matchAll(/\b([A-Z][A-Z0-9_]+)=/g)]
      .map((match) => match[1]!)
      .filter((name) => !name.startsWith("POSTGRES_"));
    expect(set).toContain("DATABASE_URL");
    for (const name of set) {
      expect(example, `${name} is not in .env.example`).toContain(`${name}=`);
    }
  });

  it("runs only scripts package.json has", () => {
    const { scripts } = JSON.parse(read("package.json")) as {
      scripts: Record<string, string>;
    };
    const run = [...section.matchAll(/^pnpm ([a-z:-]+)/gm)].map((match) => match[1]!);
    expect(run).toContain("serve");
    for (const name of run) expect(scripts, `no script ${name}`).toHaveProperty([name]);
  });
});
