import { describe, expect, it } from "vitest";
import { PARALLEL_MARKET_CURRENCIES, fairRateCaveat } from "@corridor/receipts";

describe("fair-rate caveat (#913)", () => {
  it("flags only the listed currencies, in either spelling", () => {
    expect(fairRateCaveat("iso4217:ARS")).toBe(fairRateCaveat("ars"));
    expect(fairRateCaveat("MXN")).toBeUndefined();
  });

  it("never accuses an anchor", () => {
    for (const code of PARALLEL_MARKET_CURRENCIES) {
      expect(fairRateCaveat(code)).not.toMatch(/overcharg|rip|cheat|unfair/i);
    }
  });
});
