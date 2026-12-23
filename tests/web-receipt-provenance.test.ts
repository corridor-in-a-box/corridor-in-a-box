import { describe, expect, it } from "vitest";
import { PROVENANCE_VALUES, ReceiptSchema } from "@corridor/receipts";
import {
  PROVENANCE_META,
  RECEIPT_PROVENANCE_VALUES,
  getProvenanceMeta,
} from "../web/lib/receipt-provenance";

describe("web receipt provenance badge metadata", () => {
  it("covers every provenance value defined in @corridor/receipts", () => {
    expect([...RECEIPT_PROVENANCE_VALUES]).toEqual([...PROVENANCE_VALUES]);
    for (const value of PROVENANCE_VALUES) {
      const meta = getProvenanceMeta(value);
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.explanation.length).toBeGreaterThan(20);
    }
    expect(PROVENANCE_META["anchor-signed"].variant).toBe("success");
    expect(PROVENANCE_META.unsigned.variant).toBe("default");
  });
});

describe("provenance is never optional", () => {
  it("is refused by the receipt schema when missing or unknown", () => {
    expect(ReceiptSchema.shape.provenance.safeParse(undefined).success).toBe(false);
    expect(ReceiptSchema.shape.provenance.safeParse("trusted").success).toBe(false);
  });
});
