import { describe, expect, it } from "vitest";
import { InMemoryAuditLog, InMemoryReceiptSink, recordRunReceipt } from "@corridor/engine";
import type { Receipt } from "@corridor/receipts";

const run = { idempotencyKey: "k", corridorId: "c", state: "settled" as const, version: 6 };
const receipt: Receipt = {
  id: "a".repeat(64),
  sep: 31,
  anchorDomain: "anchor.example",
  transactionId: "tx",
  kind: "receive",
  status: "completed",
  provenance: "anchor-signed",
  evidence: { rawBody: new Uint8Array([1]), host: "business.example", timestamp: 1 },
};

describe("recordRunReceipt", () => {
  it("stores the receipt and records it on the trail without moving the run", async () => {
    const receipts = new InMemoryReceiptSink();
    const audit = new InMemoryAuditLog();
    await recordRunReceipt({ receipts, audit, now: () => 42 }, run, receipt);
    expect(receipts.receipts).toEqual([receipt]);
    expect(audit.entries).toEqual([
      {
        idempotencyKey: "k",
        corridorId: "c",
        from: "settled",
        to: "settled",
        version: 6,
        at: 42,
        receiptId: receipt.id,
        receiptProvenance: "anchor-signed",
        receiptStatus: "completed",
      },
    ]);
  });

  it("writes no entry for a receipt that could not be stored", async () => {
    const audit = new InMemoryAuditLog();
    const receipts = {
      record: async () => {
        throw new Error("disk full");
      },
    };
    await expect(recordRunReceipt({ receipts, audit }, run, receipt)).rejects.toThrow(
      "disk full",
    );
    expect(audit.entries).toEqual([]);
  });
});
