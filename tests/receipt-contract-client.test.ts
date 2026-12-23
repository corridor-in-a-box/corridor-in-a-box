// SorobanReceiptContractClient against a mocked RPC server.

import { describe, expect, it, vi } from "vitest";
import { Account, Keypair, Networks } from "@stellar/stellar-sdk";
import {
  SorobanReceiptContractClient,
  type Receipt,
  type ReceiptRpcServer,
} from "@corridor/receipts";

const key = Keypair.random();
const signer = {
  publicKey: key.publicKey(),
  sign: vi.fn(async (data: Uint8Array) => key.sign(Buffer.from(data))),
};
const options = {
  contractId: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
  networkPassphrase: Networks.TESTNET,
  signer,
};
const receipt: Receipt = {
  id: "a".repeat(64),
  sep: 31,
  anchorDomain: "anchor.example",
  transactionId: "tx",
  kind: "receive",
  status: "completed",
  provenance: "anchor-signed",
  evidence: {
    rawBody: new Uint8Array([123, 125]),
    host: "business.example",
    timestamp: 1,
    signature: new Uint8Array(64),
  },
};

const server = (over: Partial<Record<keyof ReceiptRpcServer, unknown>>) =>
  ({
    getAccount: async () => new Account(key.publicKey(), "1"),
    ...over,
  }) as unknown as ReceiptRpcServer;

describe("SorobanReceiptContractClient", () => {
  it("refuses the public network unless opted in", () => {
    const publicNet = { ...options, networkPassphrase: Networks.PUBLIC, server: server({}) };
    expect(() => new SorobanReceiptContractClient(publicNet)).toThrow("allowPublicNetwork");
    expect(
      () => new SorobanReceiptContractClient({ ...publicNet, allowPublicNetwork: true }),
    ).not.toThrow();
  });

  it("sends nothing for a receipt the anchor did not sign", async () => {
    const getAccount = vi.fn();
    const client = new SorobanReceiptContractClient({
      ...options,
      server: server({ getAccount }),
    });
    const r = await client.submit({ ...receipt, provenance: "unsigned" });
    expect(r.ok ? undefined : r.error.code).toBe("NOT_SIGNED");
    expect(getAccount).not.toHaveBeenCalled();
  });

  it("reports a contract refusal from simulation without signing", async () => {
    signer.sign.mockClear();
    const sendTransaction = vi.fn();
    const client = new SorobanReceiptContractClient({
      ...options,
      server: server({
        simulateTransaction: async () => ({ error: "Error(Contract, #4)" }),
        sendTransaction,
      }),
    });
    const r = await client.submit(receipt);
    expect(r.ok ? undefined : r.error.code).toBe("REJECTED");
    expect(signer.sign).not.toHaveBeenCalled();
    expect(sendTransaction).not.toHaveBeenCalled();
  });

  it("reports an unreachable RPC", async () => {
    const client = new SorobanReceiptContractClient({
      ...options,
      server: server({
        getAccount: async () => {
          throw new Error("ECONNREFUSED");
        },
      }),
    });
    const r = await client.submit(receipt);
    expect(r.ok ? undefined : r.error.code).toBe("UNAVAILABLE");
  });
});
