import { describe, expect, it } from "vitest";
import {
  buildThreeNumbers,
  formatReceiptFigure,
  isReceiptHash,
  type ReceiptPageData,
} from "../web/lib/receipts";

const VALID_HASH = "a".repeat(64);

describe("web receipt page helpers", () => {
  it("validates 64-character hex receipt hashes", () => {
    expect(isReceiptHash(VALID_HASH)).toBe(true);
    expect(isReceiptHash("not-a-hash")).toBe(false);
    expect(isReceiptHash("a".repeat(63))).toBe(false);
  });

  it("formats recorded figures and leaves missing figures as Not recorded", () => {
    expect(formatReceiptFigure({ amount: "100.00", asset: "USD" })).toBe("100.00 USD");
    expect(formatReceiptFigure(null)).toBe("Not recorded");
  });

  it("builds Promised, Delivered, and Fair rate entries in plain words", () => {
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

    const entries = buildThreeNumbers(receipt);
    expect(entries.map((e) => [e.key, e.heading, e.value])).toEqual([
      ["promised", "Promised", "100.00 BRL"],
      ["delivered", "Delivered", "99.50 BRL"],
      ["fair", "Fair rate", "Not recorded"],
    ]);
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
  const fairDetail = (fair: ReceiptPageData["fair"]) =>
    buildThreeNumbers(data(fair))[2]!.detail;

  it("qualifies a fair figure in a parallel-market currency", () => {
    expect(fairDetail({ amount: "100", asset: "NGN" })).toContain("parallel market");
  });

  it("says nothing for other currencies, or with no figure", () => {
    expect(fairDetail({ amount: "100", asset: "BRL" })).not.toContain("parallel market");
    expect(fairDetail(null)).not.toContain("parallel market");
  });
});
