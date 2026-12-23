// What batchAttest puts on the wire (#968), and reading contract_version (#964).

import { describe, expect, it } from "vitest";
import {
  Account,
  Contract,
  Keypair,
  Networks,
  nativeToScVal,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { AnchorAttester, MAX_BATCH } from "@corridor/attester";
import { AnchorRegistry } from "@corridor/registry";
import type { ProbeResult } from "@corridor/probe";

const CONTRACT_ID = "CAHSKTAVHIES6MX2DUGNBA4VDB77WYNKEIZPOT7QX2RMJUL5RUIVKX2L";

const result = (domain: string): ProbeResult => ({
  domain,
  seps: 0b100000,
  probesRun: 0b11,
  probesPassed: 0b01,
  tomlHash: "ab".repeat(32),
  outcomes: [],
});

function recording() {
  const calls: { method: string; args: xdr.ScVal[] }[] = [];
  const real = new Contract(CONTRACT_ID);
  const signer = Keypair.random();
  const attester = new AnchorAttester({
    rpcUrl: "https://rpc.invalid",
    contractId: CONTRACT_ID,
    networkPassphrase: Networks.TESTNET,
    signer,
  });
  Object.assign(attester, {
    server: {
      getAccount: async () => new Account(signer.publicKey(), "1"),
      simulateTransaction: async () => ({ error: "HostError: Error(Contract, #10)" }),
    },
    contract: {
      call: (method: string, ...args: xdr.ScVal[]) => {
        calls.push({ method, args });
        return real.call(method, ...args);
      },
    },
  });
  return { attester, calls };
}

describe("AnchorAttester.batchAttest", () => {
  it("sends one call with an entry per result, verbatim", async () => {
    const { attester, calls } = recording();

    const sent = await attester.batchAttest([result("a.example"), result("b.example")]);

    expect(calls.map((c) => c.method)).toEqual(["batch_attest"]);
    expect(scValToNative(calls[0]!.args[1]!)).toEqual(
      ["a.example", "b.example"].map((domain) => ({
        domain,
        probes_passed: 1,
        probes_run: 3,
        seps: 32,
        toml_hash: Buffer.from("ab".repeat(32), "hex"),
      })),
    );
    expect(sent.ok ? undefined : sent.error.contractError).toBe(10);
  });

  it("sends nothing for an empty, oversized or dishonest batch", async () => {
    const { attester, calls } = recording();
    const tooMany = Array.from({ length: MAX_BATCH + 1 }, (_, i) => result(`a${i}.example`));

    for (const batch of [
      [],
      tooMany,
      [result("A.example")],
      [{ ...result("a.example"), probesPassed: 0b100 }],
    ]) {
      expect((await attester.batchAttest(batch)).ok).toBe(false);
    }
    expect(calls).toHaveLength(0);
  });
});

describe("AnchorRegistry.contractVersion", () => {
  it("reads the version the contract reports", async () => {
    const registry = new AnchorRegistry({
      rpcUrl: "https://rpc.invalid",
      contractId: CONTRACT_ID,
      networkPassphrase: Networks.TESTNET,
    });
    Object.assign(registry, {
      server: {
        simulateTransaction: async () => ({
          result: { retval: nativeToScVal(1, { type: "u32" }) },
        }),
      },
    });

    expect(await registry.contractVersion()).toBe(1);
  });
});
