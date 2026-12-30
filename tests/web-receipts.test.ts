import { describe, expect, it } from "vitest";
import {
  buildSlip,
  formatReceiptFigure,
  isReceiptHash,
  type ReceiptPageData,
} from "../web/lib/receipts";

const VALID_HASH = "a".repeat(64);
const COSTED: ReceiptPageData = {
  provenance: "anchor-signed",
  hash: VALID_HASH,
  anchorDomain: "anchor.example",
  status: "completed",
  sent: { amount: "10.00", asset: "USDC" },
  fee: { amount: "0.10", asset: "USDC" },
  promised: { amount: "55.25", asset: "BRL" },
  delivered: { amount: "55.25", asset: "BRL" },
  fair: null,
  isFixture: true,
};

describe("web receipt page helpers", () => {
  it("validates 64-character hex receipt hashes", () => {
    expect(isReceiptHash(VALID_HASH)).toBe(true);
    expect(isReceiptHash("not-a-hash")).toBe(false);
    expect(isReceiptHash("a".repeat(63))).toBe(false);
  });

  it("formats recorded figures and leaves missing figures as Not recorded", () => {
    expect(formatReceiptFigure({ amount: "100.00", asset: "USD" })).toBe("$100.00");
    expect(formatReceiptFigure(null)).toBe("Not recorded");
  });

  it("puts the figures on the slip in plain words", () => {
    const receipt: ReceiptPageData = {
      provenance: "unsigned",
      hash: VALID_HASH,
      anchorDomain: "testanchor.stellar.org",
      status: "completed",
      promised: { amount: "100.00", asset: "BRL" },
      delivered: { amount: "99.50", asset: "BRL" },
      fair: null,
      isFixture: true,
    };

    const slip = buildSlip(receipt);
    expect(slip.delivered).toBe("R$99.50");
    expect(slip.lines.map((l) => [l.term, l.value])).toEqual([
      ["Promised", "R$100.00"],
      ["Public rate", "Not recorded"],
    ]);
    expect(slip.cost).toBeNull();
  });

  it("says what a transfer cost out of every 100", () => {
    const slip = buildSlip({
      ...COSTED,
      cost: { fair: "55.92", fee: "1.00%", margin: "1.21%", total: "2.21%" },
    });
    expect(slip.lines.map((l) => [l.term, l.value])).toEqual([
      ["Sent", "10.00 USDC"],
      ["Fee", "0.10 USDC"],
      ["Promised", "R$55.25"],
      ["Worth at the public rate", "R$55.92"],
    ]);
    expect(slip.cost).toEqual({
      per100: "97.79",
      breakdown: "1.00% went on fees and 1.21% on the exchange rate.",
    });
  });

  it("does not call a better rate a cost", () => {
    const slip = buildSlip({
      ...COSTED,
      cost: { fair: "55.00", fee: "0.05%", margin: "-0.10%", total: "-0.05%" },
    });
    expect(slip.cost).toEqual({
      per100: "100.05",
      breakdown: "0.05% went on fees. The exchange rate was 0.10% better than the public one.",
    });
  });
});

describe("parallel-market caveat on the fair rate (#913)", () => {
  const data = (fair: ReceiptPageData["fair"]): ReceiptPageData => ({
    hash: "0".repeat(64),
    anchorDomain: "anchor.example",
    status: "completed",
    provenance: "unsigned",
    promised: null,
    delivered: null,
    fair,
    isFixture: true,
  });
  const fairDetail = (fair: ReceiptPageData["fair"]) => buildSlip(data(fair)).notes.join(" ");

  it("qualifies a fair figure in a parallel-market currency", () => {
    expect(fairDetail({ amount: "100", asset: "NGN" })).toContain("parallel market");
  });

  it("says nothing for other currencies, or with no figure", () => {
    expect(fairDetail({ amount: "100", asset: "BRL" })).not.toContain("parallel market");
    expect(fairDetail(null)).not.toContain("parallel market");
  });
});
