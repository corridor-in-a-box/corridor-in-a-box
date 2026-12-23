import { describe, expect, it } from "vitest";
import type { Receipt } from "@corridor/receipts";
import { tamper } from "../scripts/tamper-demo";

const receipt = (body: string): Receipt => ({
  id: "r",
  sep: 31,
  anchorDomain: "d.example",
  transactionId: "tx",
  kind: "send",
  status: "completed",
  provenance: "anchor-signed",
  evidence: {
    rawBody: new TextEncoder().encode(body),
    host: "h.example",
    timestamp: 1,
    signature: new Uint8Array(64),
  },
});

describe("tamper demonstration (#942)", () => {
  it("changes exactly one digit and leaves the original alone", () => {
    const original = receipt('{"amount_out":"109.00"}');
    const changed = tamper(original);

    expect(new TextDecoder().decode(changed.evidence.rawBody)).toBe('{"amount_out":"209.00"}');
    expect(new TextDecoder().decode(original.evidence.rawBody)).toContain("109.00");
  });

  it("refuses a body with no digit", () => {
    expect(() => tamper(receipt("{}"))).toThrow("no digit");
  });
});
