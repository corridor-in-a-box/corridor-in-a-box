import { describe, expect, it } from "vitest";
import {
  isDemonstrationDomain,
  lookUpReceipt,
  perDollar,
  type ChainReceiptRecord,
  type ChainReferencePrice,
  type ReceiptRecordSource,
} from "../web/lib/chain-receipt";
import { buildThreeNumbers } from "../web/lib/receipts";

const HASH = "9b".repeat(32);
const RECORD: ChainReceiptRecord = {
  domain: "stand-in-payouts.example",
  status: "completed",
  amount_out: "55.25",
  stellar_transaction_id: "4d".repeat(32),
  provenance: ["AnchorSigned"],
};
// What the testnet contract returns for the demonstration receipt.
const REFERENCE: ChainReferencePrice = {
  oracle: "CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W",
  currency: "BRL",
  price: 17701295017378n,
  decimals: 14,
};

const source = (
  record: ChainReceiptRecord | null,
  reference: ChainReferencePrice | null = REFERENCE,
): ReceiptRecordSource => ({
  record: async () => record,
  reference: async () => reference,
});

async function found(record: ChainReceiptRecord, reference: ChainReferencePrice | null) {
  const result = await lookUpReceipt(HASH, source(record, reference));
  if (result.state !== "found") throw new Error(`expected a receipt, got ${result.state}`);
  return result.receipt;
}

describe("reading a published receipt for /receipts/[hash]", () => {
  it("shows what the contract holds, and no quote, which it does not hold", async () => {
    const receipt = await found(RECORD, REFERENCE);
    expect(buildThreeNumbers(receipt).map((n) => n.value)).toEqual([
      "Not recorded",
      "55.25 BRL",
      "5.64 BRL per USD",
    ]);
    expect(buildThreeNumbers(receipt)[0]!.detail).toBe(
      "No quote is stored with this receipt.",
    );
    expect(receipt.provenance).toBe("anchor-signed");
    expect(receipt.isFixture).toBe(false);
  });

  it("does not guess a currency or a rate the contract did not store", async () => {
    const receipt = await found(RECORD, null);
    const [, delivered, fair] = buildThreeNumbers(receipt);
    expect(delivered!.value).toBe("55.25");
    expect(delivered!.detail).toContain("does not store the currency");
    expect(fair!.value).toBe("Not recorded");
  });

  it("gives no dollar rate for a feed whose base currency is unknown", () => {
    expect(perDollar({ ...REFERENCE, oracle: "CUNKNOWN" })).toBeNull();
    expect(perDollar({ ...REFERENCE, price: 0n })).toBeNull();
  });

  it("carries the parallel-market caveat", async () => {
    const receipt = await found(RECORD, { ...REFERENCE, currency: "NGN" });
    expect(buildThreeNumbers(receipt)[2]!.detail).toContain("parallel market");
  });

  it("marks a receipt signed for a reserved domain as a demonstration", async () => {
    expect((await found(RECORD, REFERENCE)).isDemonstration).toBe(true);
    expect(isDemonstrationDomain("anchor.example.com")).toBe(false);
    expect(isDemonstrationDomain("notexample")).toBe(false);
  });

  it("tells a missing receipt from a network that did not answer", async () => {
    expect(await lookUpReceipt(HASH, source(null, null))).toEqual({ state: "missing" });
    const down: ReceiptRecordSource = {
      record: () => Promise.reject(new Error("timeout")),
      reference: () => Promise.reject(new Error("timeout")),
    };
    expect(await lookUpReceipt(HASH, down)).toEqual({ state: "unavailable" });
  });

  it("does not show a receipt whose provenance it does not know", async () => {
    const odd = { ...RECORD, provenance: ["Something"] };
    expect(await lookUpReceipt(HASH, source(odd))).toEqual({ state: "unavailable" });
  });
});
