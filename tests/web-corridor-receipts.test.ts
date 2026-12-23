import { describe, expect, it } from "vitest";
import { receiptsForCorridor, type CorridorReceiptItem } from "../web/lib/corridor-receipts";

describe("corridor receipts helper", () => {
  const sample: CorridorReceiptItem[] = [
    {
      hash: "a".repeat(64),
      anchorDomain: "anchor.example.com",
      status: "completed",
      deliveredSummary: "100.00 BRL",
      provenance: "unsigned",
      recordedAt: "2026-12-20T10:00:00Z",
      isFixture: false,
    },
    {
      hash: "b".repeat(64),
      anchorDomain: "anchor.example.com",
      status: "completed",
      deliveredSummary: "200.00 BRL",
      provenance: "unsigned",
      recordedAt: "2026-12-21T10:00:00Z",
      isFixture: false,
    },
    {
      hash: "c".repeat(64),
      anchorDomain: "anchor.example.com",
      status: "completed",
      deliveredSummary: "999.00 BRL",
      provenance: "unsigned",
      recordedAt: "2026-12-21T11:00:00Z",
      isFixture: true,
    },
    {
      hash: "d".repeat(64),
      anchorDomain: "other.example.com",
      status: "completed",
      deliveredSummary: "50.00 NGN",
      provenance: "unsigned",
      recordedAt: "2026-12-21T12:00:00Z",
      isFixture: false,
    },
  ];

  it("filters real receipts for the corridor domain newest first and excludes fixtures", () => {
    const result = receiptsForCorridor(sample, "ANCHOR.EXAMPLE.COM");
    expect(result.map((r) => r.hash)).toEqual(["b".repeat(64), "a".repeat(64)]);
  });

  it("returns an empty array when the corridor has no domain or no matching receipts", () => {
    expect(receiptsForCorridor(sample, undefined)).toEqual([]);
    expect(receiptsForCorridor(sample, "none.example.com")).toEqual([]);
  });
});
