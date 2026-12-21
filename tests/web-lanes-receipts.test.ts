import { describe, expect, it } from "vitest";
import { summarizeLaneReceipts } from "../web/lib/lanes-receipts-overview";

describe("lanes with receipts overview", () => {
  it("counts only real receipts and leaves lanes without real receipts at zero", () => {
    const rows = summarizeLaneReceipts(
      [
        { id: "usdc-brl", label: "USDC → BRL", anchorDomain: "brl.example.com" },
        { id: "usdc-ngn", label: "USDC → NGN", anchorDomain: "ngn.example.com" },
        { id: "usdc-kes", label: "USDC → KES" },
      ],
      [
        { hash: "a".repeat(64), anchorDomain: "BRL.EXAMPLE.COM", isFixture: false },
        { hash: "b".repeat(64), anchorDomain: "brl.example.com", isFixture: false },
        { hash: "c".repeat(64), anchorDomain: "ngn.example.com", isFixture: true },
      ],
    );

    expect(rows).toEqual([
      { id: "usdc-brl", label: "USDC → BRL", realReceiptCount: 2, hasReceipts: true },
      { id: "usdc-ngn", label: "USDC → NGN", realReceiptCount: 0, hasReceipts: false },
      { id: "usdc-kes", label: "USDC → KES", realReceiptCount: 0, hasReceipts: false },
    ]);
  });
});
