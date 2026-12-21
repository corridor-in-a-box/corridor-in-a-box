import { describe, expect, it } from "vitest";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { AnchorKeyResolver } from "@corridor/receipts";
import {
  checkAnchorKey,
  decodeBoundKey,
  formatKeysCheck,
  parseKeysArgs,
  type BoundKeySource,
} from "../packages/cli/src/keys";

const KEY_A = Keypair.random().publicKey();
const KEY_B = Keypair.random().publicKey();

function mockFetchWithToml(body: string, status = 200): typeof fetch {
  return (async () =>
    new Response(body, {
      status,
      headers: { "content-type": "text/plain" },
    })) as unknown as typeof fetch;
}

function stubChain(key: string | null): BoundKeySource {
  return {
    async keyFor() {
      return key;
    },
  };
}

function failingChain(message: string): BoundKeySource {
  return {
    async keyFor() {
      throw new Error(message);
    },
  };
}

describe("corridor keys check (#937)", () => {
  it("reports match when stellar.toml SIGNING_KEY equals the on-chain bound key", async () => {
    const tomlResolver = new AnchorKeyResolver({
      fetchImpl: mockFetchWithToml(`SIGNING_KEY="${KEY_A}"\n`),
    });

    const report = await checkAnchorKey("anchor.example.com", {
      tomlResolver,
      chainSource: stubChain(KEY_A),
    });

    expect(report).toEqual({
      domain: "anchor.example.com",
      status: "match",
      tomlKey: KEY_A,
      chainKey: KEY_A,
    });
    expect(formatKeysCheck(report)).toContain("status: match");
  });

  it("reports mismatch when stellar.toml SIGNING_KEY differs from the on-chain bound key", async () => {
    const tomlResolver = new AnchorKeyResolver({
      fetchImpl: mockFetchWithToml(`SIGNING_KEY="${KEY_A}"\n`),
    });

    const report = await checkAnchorKey("anchor.example.com", {
      tomlResolver,
      chainSource: stubChain(KEY_B),
    });

    expect(report).toEqual({
      domain: "anchor.example.com",
      status: "mismatch",
      tomlKey: KEY_A,
      chainKey: KEY_B,
    });
    const text = formatKeysCheck(report);
    expect(text).toContain("status: mismatch");
    expect(text).toContain(KEY_A);
    expect(text).toContain(KEY_B);
  });

  it("reports not-bound when no key is bound on chain for the domain", async () => {
    const tomlResolver = new AnchorKeyResolver({
      fetchImpl: mockFetchWithToml(`SIGNING_KEY="${KEY_A}"\n`),
    });

    const report = await checkAnchorKey("anchor.example.com", {
      tomlResolver,
      chainSource: stubChain(null),
    });

    expect(report).toEqual({
      domain: "anchor.example.com",
      status: "not-bound",
      tomlKey: KEY_A,
    });
  });

  it("reports toml-error when stellar.toml is unreachable (HTTP error or network failure)", async () => {
    const http503 = new AnchorKeyResolver({
      fetchImpl: mockFetchWithToml("Service Unavailable", 503),
    });
    const r1 = await checkAnchorKey("anchor.example.com", {
      tomlResolver: http503,
      chainSource: stubChain(KEY_A),
    });
    expect(r1.status).toBe("toml-error");
    expect(r1.error).toContain("FETCH_FAILED");
    expect(r1.chainKey).toBe(KEY_A);

    const networkDown = new AnchorKeyResolver({
      fetchImpl: (async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
    });
    const r2 = await checkAnchorKey("anchor.example.com", {
      tomlResolver: networkDown,
      chainSource: stubChain(null),
    });
    expect(r2.status).toBe("toml-error");
    expect(r2.error).toContain("ECONNREFUSED");
    expect(r2.chainKey).toBeUndefined();
  });

  it("reports toml-error when stellar.toml has no SIGNING_KEY or domain is invalid", async () => {
    const noKey = new AnchorKeyResolver({
      fetchImpl: mockFetchWithToml('VERSION="2.0.0"\n'),
    });
    const r1 = await checkAnchorKey("anchor.example.com", {
      tomlResolver: noKey,
      chainSource: stubChain(KEY_A),
    });
    expect(r1.status).toBe("toml-error");
    expect(r1.error).toContain("NO_SIGNING_KEY");

    const r2 = await checkAnchorKey("not a domain", {
      tomlResolver: noKey,
      chainSource: stubChain(null),
    });
    expect(r2.status).toBe("toml-error");
    expect(r2.error).toContain("BAD_DOMAIN");
  });

  it("reports chain-error when the Soroban RPC read fails", async () => {
    const tomlResolver = new AnchorKeyResolver({
      fetchImpl: mockFetchWithToml(`SIGNING_KEY="${KEY_A}"\n`),
    });

    const report = await checkAnchorKey("anchor.example.com", {
      tomlResolver,
      chainSource: failingChain("RPC timeout"),
    });

    expect(report).toEqual({
      domain: "anchor.example.com",
      status: "chain-error",
      tomlKey: KEY_A,
      error: "RPC timeout",
    });
  });

  it("decodes 32-byte raw ed25519 keys and null from Receipts::key_for", () => {
    expect(decodeBoundKey(null)).toBeNull();
    expect(decodeBoundKey(undefined)).toBeNull();
    const raw = StrKey.decodeEd25519PublicKey(KEY_A);
    expect(decodeBoundKey(new Uint8Array(raw))).toBe(KEY_A);
    expect(decodeBoundKey(KEY_A)).toBe(KEY_A);
    expect(() => decodeBoundKey(new Uint8Array(16))).toThrow("expected 32");
  });

  it("parses corridor keys check CLI arguments", () => {
    expect(parseKeysArgs(["check", "anchor.example.com"])).toEqual({
      subcommand: "check",
      domain: "anchor.example.com",
      network: "testnet",
      json: false,
    });
    expect(
      parseKeysArgs([
        "check",
        "anchor.example.com",
        "--contract",
        "C123",
        "--network=public",
        "--rpc",
        "https://rpc.example",
        "--json",
      ]),
    ).toEqual({
      subcommand: "check",
      domain: "anchor.example.com",
      network: "public",
      contractId: "C123",
      rpcUrl: "https://rpc.example",
      json: true,
    });
    expect(parseKeysArgs(["check"])).toBeNull();
    expect(parseKeysArgs(["other", "anchor.example.com"])).toBeNull();
    expect(parseKeysArgs(["check", "anchor.example.com", "--network", "devnet"])).toBeNull();
  });
});
