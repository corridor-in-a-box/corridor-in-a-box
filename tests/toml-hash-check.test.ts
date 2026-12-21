import { describe, expect, it, vi } from "vitest";
import { parseCorridor, type Corridor } from "@corridor/manifest";
import { tomlHash } from "@corridor/probe";
import { tomlHashCheck } from "@corridor/stellar";
import type { GateContext } from "@corridor/engine";
import type { AttestationSource } from "@corridor/router";
import type { PaymentIntent } from "@corridor/types";

const DOMAIN = "anchor.example";
const TOML = 'VERSION = "2.0.0"\nDIRECT_PAYMENT_SERVER = "https://anchor.example/sep31"\n';

const intent: PaymentIntent = {
  idempotencyKey: "toml-hash-check",
  corridorId: "test",
  sender: { id: "sender" },
  recipient: { id: "recipient" },
  sourceAmount: { asset: "USDC", amount: "100.00" },
};

function corridor(domain = DOMAIN): Corridor {
  const parsed = parseCorridor({
    id: "test",
    source: { name: "S", asset: "USDC", endpoints: { home_domain: "source.example" } },
    dest: { name: "D", asset: "iso4217:ARS", endpoints: { home_domain: domain } },
    fx: { path: ["ARS", "USDC", "ARS"], who_holds_risk: "receiving_anchor" },
    compliance: { source_jurisdiction: "AR", dest_jurisdiction: "AR" },
    settlement: { network: "public", asset_issuer: "GISSUER" },
    recovery: {},
  });
  if (!parsed.ok) throw new Error("fixture invalid");
  return parsed.value;
}

function context(domain = DOMAIN): GateContext {
  return {
    intent,
    corridor: corridor(domain),
    quote: {
      id: "quote-1",
      price: "1.0",
      expiresAt: Date.now() + 60_000,
      sourceAmount: { asset: "USDC", amount: "100.00" },
      destAmount: { asset: "ARS", amount: "100.00" },
      firm: true,
    },
    opened: {
      transactionId: "tx-1",
      instructions: { kind: "stellar_payment", to: "GDEPOSIT" },
      depositAddress: "GDEPOSIT",
    },
    now: Date.now(),
    attempt: 0,
  };
}

function source(hash: string): AttestationSource {
  return {
    serves: async () => true,
    staleness: async () => 0,
    tomlHash: async () => hash,
  };
}

const responseWith = (text: string, status = 200) => new Response(text, { status });

describe("tomlHash", () => {
  it("changes when only whitespace changes", () => {
    expect(tomlHash('VERSION = "2.0.0"\n')).not.toBe(tomlHash('VERSION  =  "2.0.0"\n'));
  });

  it("hashes CRLF and LF line endings differently (no normalization)", () => {
    const lf = 'VERSION = "2.0.0"\nDIRECT_PAYMENT_SERVER = "https://anchor.example/sep31"\n';
    const crlf = lf.replaceAll("\n", "\r\n");
    expect(tomlHash(crlf)).not.toBe(tomlHash(lf));
  });
});

describe("tomlHashCheck", () => {
  it("passes when the live TOML hash matches the attestation", async () => {
    const fetchImpl = vi.fn(async () => responseWith(TOML)) as unknown as typeof fetch;
    const result = await tomlHashCheck({ registry: source(tomlHash(TOML)), fetchImpl }).run(
      context(),
    );
    expect(result).toMatchObject({ name: "anchor.toml.hash", passed: true });
  });

  it("returns PRESETTLE_ANCHOR_DRIFT with safe prefixes when hashes differ", async () => {
    const attestedHash = tomlHash(TOML + "\n");
    const liveHash = tomlHash(TOML);
    const result = await tomlHashCheck({
      registry: source(attestedHash),
      fetchImpl: vi.fn(async () => responseWith(TOML)) as unknown as typeof fetch,
    }).run(context());

    expect(result.passed).toBe(false);
    expect(result.code).toBe("PRESETTLE_ANCHOR_DRIFT");
    expect(result.detail).toContain(`attested=${attestedHash.slice(0, 10)}`);
    expect(result.detail).toContain(`live=${liveHash.slice(0, 10)}`);
    expect(result.detail).not.toContain(attestedHash);
    expect(result.detail).not.toContain(liveHash);
  });

  it("fails closed when fetch rejects", async () => {
    const result = await tomlHashCheck({
      registry: source(tomlHash(TOML)),
      fetchImpl: vi.fn(async () => {
        throw new Error("network");
      }) as unknown as typeof fetch,
    }).run(context());
    expect(result).toMatchObject({
      passed: false,
      code: "PRESETTLE_ANCHOR_DRIFT",
      detail: "stellar.toml fetch failed",
    });
  });

  it("allows an exactly listed unattested domain without registry or fetch access", async () => {
    const registry = source(tomlHash(TOML));
    const lookup = vi.spyOn(registry, "tomlHash");
    const fetchImpl = vi.fn(async () => responseWith(TOML)) as unknown as typeof fetch;
    const result = await tomlHashCheck({
      registry,
      fetchImpl,
      allowUnattestedDomains: [DOMAIN],
    }).run(context());
    expect(result).toMatchObject({ passed: true, detail: "unattested domain allowed" });
    expect(lookup).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects an unsafe URL before fetch", async () => {
    const fetchImpl = vi.fn(async () => responseWith(TOML)) as unknown as typeof fetch;
    const result = await tomlHashCheck({
      registry: source(tomlHash(TOML)),
      fetchImpl,
    }).run(context("127.0.0.1"));
    expect(result).toMatchObject({ passed: false, code: "PRESETTLE_ANCHOR_DRIFT" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    ["uppercase", (hash: string) => hash.toUpperCase()],
    [
      "mixed-case",
      (hash: string) =>
        hash
          .split("")
          .map((char, index) => (index % 2 === 0 ? char.toUpperCase() : char))
          .join(""),
    ],
    ["surrounding whitespace", (hash: string) => `  ${hash.toUpperCase()}\n`],
  ])("accepts a %s hex pin for the same digest", async (_label, format) => {
    const fetchImpl = vi.fn(async () => responseWith(TOML)) as unknown as typeof fetch;
    const result = await tomlHashCheck({
      registry: source(format(tomlHash(TOML))),
      fetchImpl,
    }).run(context());
    expect(result).toMatchObject({
      passed: true,
      detail: "stellar.toml hash matches attestation",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith(
      `https://${DOMAIN}/.well-known/stellar.toml`,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });

  it("rejects a single-byte tamper of the live TOML", async () => {
    const tampered = TOML.replace('VERSION = "2.0.0"', 'VERSION = "2.0.1"');
    expect(tampered).not.toBe(TOML);
    const result = await tomlHashCheck({
      registry: source(tomlHash(TOML)),
      fetchImpl: vi.fn(async () => responseWith(tampered)) as unknown as typeof fetch,
    }).run(context());
    expect(result.passed).toBe(false);
    expect(result.code).toBe("PRESETTLE_ANCHOR_DRIFT");
    expect(result.detail).toContain("stellar.toml hash mismatch");
  });

  it("pins CRLF content against an LF attestation as a mismatch, and vice versa", async () => {
    const crlfToml = TOML.replaceAll("\n", "\r\n");

    const crlfLive = await tomlHashCheck({
      registry: source(tomlHash(TOML)),
      fetchImpl: vi.fn(async () => responseWith(crlfToml)) as unknown as typeof fetch,
    }).run(context());
    expect(crlfLive).toMatchObject({ passed: false, code: "PRESETTLE_ANCHOR_DRIFT" });

    const crlfAttested = await tomlHashCheck({
      registry: source(tomlHash(crlfToml)),
      fetchImpl: vi.fn(async () => responseWith(crlfToml)) as unknown as typeof fetch,
    }).run(context());
    expect(crlfAttested.passed).toBe(true);
  });

  it("fails closed when the fetch exceeds timeoutMs", async () => {
    const fetchImpl = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("The operation timed out.", "TimeoutError")),
          );
        }),
    ) as unknown as typeof fetch;
    const result = await tomlHashCheck({
      registry: source(tomlHash(TOML)),
      fetchImpl,
      timeoutMs: 10,
    }).run(context());
    expect(result).toMatchObject({
      passed: false,
      code: "PRESETTLE_ANCHOR_DRIFT",
      detail: "stellar.toml fetch failed",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("passes when fetch follows a redirect to the pinned TOML", async () => {
    // fetch follows redirects by default; the check hashes the final body.
    const redirected = responseWith(TOML);
    Object.defineProperty(redirected, "redirected", { value: true });
    Object.defineProperty(redirected, "url", {
      value: `https://${DOMAIN}/.well-known/stellar.toml`,
    });
    const fetchImpl = vi.fn(async () => redirected) as unknown as typeof fetch;
    const result = await tomlHashCheck({
      registry: source(tomlHash(TOML)),
      fetchImpl,
    }).run(context());
    expect(result.passed).toBe(true);
    expect(fetchImpl).toHaveBeenCalledWith(
      `https://${DOMAIN}/.well-known/stellar.toml`,
      expect.not.objectContaining({ redirect: "manual" }),
    );
  });

  it("fails closed on a surfaced redirect response instead of hashing it", async () => {
    const redirect = new Response(null, {
      status: 302,
      headers: { location: "https://elsewhere.example/.well-known/stellar.toml" },
    });
    const result = await tomlHashCheck({
      registry: source(tomlHash(TOML)),
      fetchImpl: vi.fn(async () => redirect) as unknown as typeof fetch,
    }).run(context());
    expect(result).toMatchObject({
      passed: false,
      code: "PRESETTLE_ANCHOR_DRIFT",
      detail: "stellar.toml fetch returned HTTP 302",
    });
  });

  it("makes zero network calls: only the injected fetch is used", async () => {
    const globalFetch = vi.fn(async () => {
      throw new Error("real network access is forbidden in unit tests");
    });
    vi.stubGlobal("fetch", globalFetch);
    try {
      const fetchImpl = vi.fn(async () => responseWith(TOML)) as unknown as typeof fetch;
      const result = await tomlHashCheck({
        registry: source(tomlHash(TOML)),
        fetchImpl,
      }).run(context());
      expect(result.passed).toBe(true);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      expect(globalFetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
