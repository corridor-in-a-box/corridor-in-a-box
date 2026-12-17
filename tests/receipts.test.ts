import { describe, expect, it } from "vitest";
import {
  PROVENANCE_VALUES,
  RECEIPT_STATUSES,
  ReceiptSchema,
  parseReceipt,
} from "@corridor/receipts";

const baseReceipt = {
  id: "a".repeat(64),
  sep: 31 as const,
  anchorDomain: "anchor.example",
  transactionId: "tx-123",
  kind: "receive",
  status: "completed" as const,
  amountIn: { asset: "USDC", amount: "100.00" },
  amountOut: { asset: "iso4217:ARS", amount: "135000.00" },
  amountFee: { asset: "USDC", amount: "0.50" },
  quoteId: "quote-123",
  stellarTransactionId: "b".repeat(64),
  startedAt: "2026-12-16T10:00:00Z",
  completedAt: "2026-12-16T10:05:00Z",
  provenance: "anchor-signed" as const,
  evidence: {
    rawBody: new Uint8Array([123, 34, 115, 116, 97, 116, 117, 115, 34, 58, 125]),
    host: "api.anchor.example",
    timestamp: 1_797_422_400,
    signature: new Uint8Array(64).fill(7),
    signingKey: "G" + "A".repeat(55),
  },
  promised: { asset: "iso4217:ARS", amount: "134500.00" },
  reference: {
    source: "reflector",
    ledger: 5_000_000,
    timestamp: "2026-12-16T10:05:00Z",
    rate: "1350.00",
  },
};

describe("receipt types", () => {
  it("round-trips a full receipt", () => {
    const parsed = parseReceipt(baseReceipt);
    expect(parsed).toEqual(baseReceipt);
    expect(ReceiptSchema.parse(structuredClone(parsed))).toEqual(parsed);
  });

  it("round-trips a minimal unsigned receipt", () => {
    const minimal = {
      id: "receipt-1",
      sep: 6 as const,
      anchorDomain: "anchor.example",
      transactionId: "tx-456",
      kind: "withdraw",
      status: "pending_anchor" as const,
      provenance: "unsigned" as const,
      evidence: {
        rawBody: new Uint8Array([1, 2, 3]),
        host: "anchor.example",
        timestamp: 0,
      },
    };
    expect(parseReceipt(minimal)).toEqual(minimal);
  });

  it("accepts every defined provenance", () => {
    for (const provenance of PROVENANCE_VALUES) {
      expect(ReceiptSchema.safeParse({ ...baseReceipt, provenance }).success).toBe(true);
    }
  });

  it("accepts every defined receipt status", () => {
    for (const status of RECEIPT_STATUSES) {
      expect(ReceiptSchema.safeParse({ ...baseReceipt, status }).success).toBe(true);
    }
  });

  it("rejects an unknown status", () => {
    const result = ReceiptSchema.safeParse({ ...baseReceipt, status: "maybe_paid" });
    expect(result.success).toBe(false);
  });

  it("rejects an unknown provenance", () => {
    const result = ReceiptSchema.safeParse({ ...baseReceipt, provenance: "oracle-signed" });
    expect(result.success).toBe(false);
  });

  it("rejects numeric money amounts", () => {
    const result = ReceiptSchema.safeParse({
      ...baseReceipt,
      amountIn: { asset: "USDC", amount: 100 },
    });
    expect(result.success).toBe(false);
  });

  it("rejects malformed money amounts", () => {
    const result = ReceiptSchema.safeParse({
      ...baseReceipt,
      amountOut: { asset: "USDC", amount: "-1.00" },
    });
    expect(result.success).toBe(false);
  });

  it("rejects non-byte evidence", () => {
    const result = ReceiptSchema.safeParse({
      ...baseReceipt,
      evidence: { ...baseReceipt.evidence, rawBody: "{}" },
    });
    expect(result.success).toBe(false);
  });

  it("rejects a SEP other than 6, 24 or 31", () => {
    expect(ReceiptSchema.safeParse({ ...baseReceipt, sep: 38 }).success).toBe(false);
  });
});
