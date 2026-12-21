import { describe, expect, it } from "vitest";
import { parseCorridor, type Corridor } from "@corridor/manifest";
import { createMockAdapter } from "@corridor/adapter-kit";
import { StaticRouteResolver } from "@corridor/router";
import {
  InMemoryIdempotencyStore,
  InMemoryReceiptSink,
  createMockSubmitter,
  execute,
  noopReceiptSink,
  type EngineDeps,
  type ReceiptSink,
} from "@corridor/engine";
import { parseReceipt, type Receipt } from "@corridor/receipts";
import type { PaymentIntent } from "@corridor/types";

function receipt(transactionId: string): Receipt {
  return parseReceipt({
    id: "a".repeat(64),
    sep: 31,
    anchorDomain: "anchor.example",
    transactionId,
    kind: "receive",
    status: "completed",
    provenance: "anchor-signed",
    evidence: {
      rawBody: new TextEncoder().encode(`{"id":"${transactionId}"}`),
      host: "api.sender.example",
      timestamp: 1_797_422_400,
    },
  });
}

function corridor(): Corridor {
  const r = parseCorridor({
    id: "test",
    source: { name: "S", asset: "USDC", endpoints: { home_domain: "s.example" } },
    dest: {
      name: "D",
      asset: "iso4217:ARS",
      endpoints: {
        home_domain: "d.example",
        transfer_server_sep31: "https://d.example/sep31",
        endpoints_verified_at: "1970-01-01",
      },
    },
    fx: { path: ["ARS", "USDC", "ARS"], who_holds_risk: "receiving_anchor" },
    compliance: { source_jurisdiction: "AR", dest_jurisdiction: "AR" },
    settlement: { network: "public", asset_issuer: "GISSUER" },
    recovery: {},
    proof: {
      canary_completed_at: "1970-01-01T00:00:00Z",
      stellar_tx_hash: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
      anchor_transaction_id: "canary-test",
      amount: "1",
      max_age_days: 50000,
    },
  });
  if (!r.ok) throw new Error("fixture invalid");
  return r.value;
}

const intent: PaymentIntent = {
  idempotencyKey: "receipt-sink-1",
  corridorId: "test",
  sender: { id: "s" },
  recipient: { id: "r" },
  sourceAmount: { asset: "USDC", amount: "100.00" },
};

function deps(receipts?: ReceiptSink): EngineDeps {
  return {
    resolver: new StaticRouteResolver(() => createMockAdapter(), {
      trustManifestWithoutAttestation: true,
    }),
    submitter: createMockSubmitter(),
    idempotency: new InMemoryIdempotencyStore(),
    sleep: async () => {},
    trustManifestWithoutAttestation: true,
    unsafeSkipPreSettleGate: true,
    ...(receipts ? { receipts } : {}),
  };
}

describe("ReceiptSink port", () => {
  it("has a no-op default that accepts a receipt and keeps nothing", async () => {
    expect(noopReceiptSink.record(receipt("tx-1"))).toBeUndefined();
    await expect(
      Promise.resolve(noopReceiptSink.record(receipt("tx-2"))),
    ).resolves.toBeUndefined();
  });

  it("keeps receipts in memory in the order they were recorded, raw bytes untouched", () => {
    const sink = new InMemoryReceiptSink();
    const first = receipt("tx-1");
    const second = receipt("tx-2");
    sink.record(first);
    sink.record(second);
    expect(sink.receipts.map((r) => r.transactionId)).toEqual(["tx-1", "tx-2"]);
    expect(sink.receipts[0].evidence.rawBody).toBe(first.evidence.rawBody);
  });

  it("accepts any implementation, synchronous or asynchronous", async () => {
    const stored: string[] = [];
    const asyncSink: ReceiptSink = {
      async record(r) {
        stored.push(r.transactionId);
      },
    };
    await asyncSink.record(receipt("tx-async"));
    expect(stored).toEqual(["tx-async"]);
  });

  it("is injected on EngineDeps like Metrics and leaves a run unchanged, with or without one", async () => {
    const without = await execute(intent, corridor(), deps());
    const sink = new InMemoryReceiptSink();
    const withSink = await execute(
      { ...intent, idempotencyKey: "receipt-sink-2" },
      corridor(),
      deps(sink),
    );
    expect(without.ok).toBe(true);
    expect(withSink.ok).toBe(true);
    if (without.ok && withSink.ok) expect(withSink.value.state).toBe(without.value.state);
  });
});
