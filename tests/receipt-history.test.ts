import { describe, expect, it } from "vitest";
import { buildReceiptHistory, type Receipt } from "@corridor/receipts";

const receipt = (id: string, timestamp: number): Receipt => ({
  id,
  sep: 31,
  anchorDomain: "d.example",
  transactionId: "tx",
  kind: "send",
  status: "completed",
  provenance: "unsigned",
  evidence: { rawBody: new Uint8Array([1]), host: "h.example", timestamp },
});

describe("receipt history (#951)", () => {
  it("orders oldest first, drops repeats and leaves the signed bytes out", () => {
    const history = buildReceiptHistory([receipt("b", 2), receipt("a", 1), receipt("b", 2)]);

    expect(history.receipts.map((r) => r.id)).toEqual(["a", "b"]);
    expect(history.receipts[0]).not.toHaveProperty("evidence");
    expect(JSON.stringify(history)).not.toContain("h.example");
  });
});
