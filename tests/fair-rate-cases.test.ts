// Fixed-price cases for the fair rate (#914), worked by the method in
// docs/receipts-fair-rate.md. Amounts are in USDC and ARS.
import { describe, expect, it } from "vitest";

const CASES = [
  {
    name: "the documented example",
    sent: 200,
    fee: 3,
    got: 1330,
    reference: 1350,
    feeBps: 150,
    marginBps: 148,
  },
  {
    name: "zero fee",
    sent: 200,
    fee: 0,
    got: 1330,
    reference: 1350,
    feeBps: 0,
    marginBps: 148,
  },
  {
    name: "negative margin",
    sent: 200,
    fee: 3,
    got: 1363.5,
    reference: 1350,
    feeBps: 150,
    marginBps: -100,
  },
];

describe("fair-rate cases", () => {
  it.each(CASES)("$name is consistent with the documented formulas", (c) => {
    expect(Math.round((c.fee / c.sent) * 10_000)).toBe(c.feeBps);
    expect(Math.round(((c.reference - c.got) / c.reference) * 10_000)).toBe(c.marginBps);
  });

  it.todo("the calculation matches each case (#910)");
  it.todo("a missing reference price gives no fair figure, not a zero one (#910)");
  it.todo("a stale reference price is refused (#910)");
});
