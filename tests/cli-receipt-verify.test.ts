import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import {
  parseReceiptArgs,
  verifyReceiptFile,
  verifyReceiptHash,
  type ReceiptLookup,
} from "../packages/cli/src/receipt-verify";
import type { TomlKeyResolver } from "../packages/cli/src/keys";
import { ok } from "@corridor/types";

const anchor = Keypair.random();
const body = '{"status":"completed","amount_out":"1500.00"}';
const id = createHash("sha256").update(body).digest("hex");
const file = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    id,
    anchorDomain: "anchor.example",
    host: "business.example",
    timestamp: 1_700_000_000,
    signature: Buffer.from(
      anchor.sign(Buffer.from(`1700000000.business.example.${body}`)),
    ).toString("base64"),
    body,
    ...over,
  });
const keys: TomlKeyResolver = { resolve: async () => ok({ current: anchor.publicKey() }) };
const chain = (domain: string | null): ReceiptLookup => ({
  get: async () => (domain === null ? null : { domain, status: "completed" }),
});
const results = (r: { checks: readonly { name: string; result: string }[] }) =>
  Object.fromEntries(r.checks.map((c) => [c.name, c.result]));

describe("corridor receipt verify", () => {
  it("passes a valid receipt and names each check", async () => {
    const r = await verifyReceiptFile(file(), { keys, lookup: chain("anchor.example") });
    expect(r.verified).toBe(true);
    expect(results(r)).toEqual({
      hash: "pass",
      key: "pass",
      signature: "pass",
      chain: "pass",
    });
  });

  it.each([
    ["body", { body: body.replace("1500", "9500") }, { hash: "fail", signature: "fail" }],
    ["host", { host: "someone.else" }, { signature: "fail" }],
    ["timestamp", { timestamp: 1_700_000_001 }, { signature: "fail" }],
  ])("fails when the %s is tampered with", async (_name, over, failed) => {
    const r = await verifyReceiptFile(file(over), { keys });
    expect(r.verified).toBe(false);
    expect(results(r)).toMatchObject(failed);
  });

  it("fails against another key", async () => {
    const r = await verifyReceiptFile(file(), { keys, key: Keypair.random().publicKey() });
    expect(results(r).signature).toBe("fail");
  });

  it("fails when the contract holds it for another domain", async () => {
    const r = await verifyReceiptFile(file(), { keys, lookup: chain("other.example") });
    expect(r.verified).toBe(false);
  });

  it("verifies a hash only when the contract holds it", async () => {
    expect((await verifyReceiptHash(id, chain("anchor.example"))).verified).toBe(true);
    expect((await verifyReceiptHash(id, chain(null))).verified).toBe(false);
  });

  it("parses its arguments", () => {
    expect(parseReceiptArgs(["verify", "r.json", "--offline"])).toMatchObject({
      target: "r.json",
      offline: true,
      network: "testnet",
    });
    expect(parseReceiptArgs(["verify"])).toBeNull();
    expect(parseReceiptArgs(["verify", "a", "b"])).toBeNull();
    expect(parseReceiptArgs(["show", "a"])).toBeNull();
  });
});
