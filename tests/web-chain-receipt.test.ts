import { describe, expect, it } from "vitest";
import demo from "../examples/receipt-demo/receipt.json";
import {
  isDemonstrationDomain,
  lookUpReceipt,
  perDollar,
  type ChainReceiptRecord,
  type ChainReferencePrice,
  type ReceiptRecordSource,
} from "../web/lib/chain-receipt";
import { buildSlip } from "../web/lib/receipts";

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
    const slip = buildSlip(receipt);
    expect(slip.delivered).toBe("R$55.25");
    expect(slip.lines.map((l) => [l.term, l.value])).toEqual([
      ["Promised", "Not recorded"],
      ["Public rate", "5.64 BRL per USD"],
    ]);
    // Without the signed text the currency sent is unknown, so there is no cost to claim.
    expect(slip.cost).toBeNull();
    expect(receipt.provenance).toBe("anchor-signed");
    expect(receipt.isFixture).toBe(false);
  });

  it("does not guess a currency or a rate the contract did not store", async () => {
    const receipt = await found(RECORD, null);
    const slip = buildSlip(receipt);
    expect(slip.delivered).toBe("55.25");
    expect(slip.notes.join(" ")).toContain("does not store the currency");
    expect(slip.lines.at(-1)!.value).toBe("Not recorded");
  });

  it("gives no dollar rate for a feed whose base currency is unknown", () => {
    expect(perDollar({ ...REFERENCE, oracle: "CUNKNOWN" })).toBeNull();
    expect(perDollar({ ...REFERENCE, price: 0n })).toBeNull();
  });

  it("carries the parallel-market caveat", async () => {
    const receipt = await found(RECORD, { ...REFERENCE, currency: "NGN" });
    expect(buildSlip(receipt).notes.join(" ")).toContain("parallel market");
  });

  it("works out the cost from the signed text, but only the text of this receipt", async () => {
    const id = demo.id;
    const known = await lookUpReceipt(id, source(RECORD), demo.body);
    if (known.state !== "found") throw new Error(known.state);
    expect(known.receipt.cost).toEqual({
      fair: "55.92",
      fee: "1.00%",
      margin: "1.21%",
      total: "2.21%",
    });
    expect(known.receipt.sent).toEqual({ amount: "10.00", asset: "USDC" });

    const altered = await lookUpReceipt(
      id,
      source(RECORD),
      demo.body.replace("10.00", "90.00"),
    );
    if (altered.state !== "found") throw new Error(altered.state);
    expect(altered.receipt.sent).toBeNull();
    expect(altered.receipt.cost).toBeNull();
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
