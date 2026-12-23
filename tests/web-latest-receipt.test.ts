import { describe, expect, it } from "vitest";
import { buildReceiptHistory, type Receipt } from "@corridor/receipts";
import generated from "../web/lib/generated/testnet-receipts.json";
import { assetCode, latestTestnetReceipt } from "../web/lib/latest-receipt";
import { isReceiptHash } from "../web/lib/receipts";

const receipt = (id: string, timestamp: number, over: Partial<Receipt> = {}): Receipt => ({
  id,
  sep: 31,
  anchorDomain: "testanchor.stellar.org",
  transactionId: "tx",
  kind: "send",
  status: "completed",
  provenance: "anchor-signed",
  evidence: { rawBody: new Uint8Array([1]), host: "business.example", timestamp },
  ...over,
});

const OLD = "a".repeat(64);
const NEW = "b".repeat(64);

describe("latest testnet receipt (#952)", () => {
  it("picks the newest receipt of a published history, whatever its order", () => {
    const history = buildReceiptHistory([
      receipt(NEW, 1_797_000_000),
      receipt(OLD, 1_796_000_000),
    ]);
    expect(latestTestnetReceipt(history)?.id).toBe(NEW);
    expect(
      latestTestnetReceipt({ ...history, receipts: [...history.receipts].reverse() })?.id,
    ).toBe(NEW);
  });

  it("shows a refunded or failed receipt when it is the newest", () => {
    const history = buildReceiptHistory([
      receipt(OLD, 1_796_000_000),
      receipt(NEW, 1_797_000_000, { status: "refunded" }),
    ]);
    expect(latestTestnetReceipt(history)?.status).toBe("refunded");
  });

  it("has nothing to show for an empty history or a version it does not know", () => {
    expect(latestTestnetReceipt({ version: 1, receipts: [] })).toBeUndefined();
    const history = buildReceiptHistory([receipt(OLD, 1_796_000_000)]);
    expect(latestTestnetReceipt({ ...history, version: 2 })).toBeUndefined();
  });

  it("skips entries the receipt page could not open", () => {
    const history = buildReceiptHistory([
      receipt(OLD, 1_796_000_000),
      receipt("sample-receipt", 1_797_000_000),
      receipt(NEW, 0),
    ]);
    expect(latestTestnetReceipt(history)?.id).toBe(OLD);
  });

  it("commits only well-formed receipts, and no made-up anchors", () => {
    expect(generated.version).toBe(1);
    for (const entry of generated.receipts as { id: string; anchorDomain: string }[]) {
      expect(isReceiptHash(entry.id)).toBe(true);
      expect(entry.anchorDomain).not.toMatch(
        /(^|\.)(example(\.\w+)?|test|invalid|localhost)$/,
      );
    }
  });

  it("shortens asset identifiers to their code", () => {
    expect(assetCode("stellar:USDC:GABC")).toBe("USDC");
    expect(assetCode("iso4217:BRL")).toBe("BRL");
    expect(assetCode("USDC")).toBe("USDC");
  });
});
