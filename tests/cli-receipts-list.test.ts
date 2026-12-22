import { describe, expect, it } from "vitest";
import {
  decodeReceiptRecord,
  formatReceiptList,
  listReceipts,
  parseReceiptsArgs,
  type ListedReceipt,
  type ReceiptPageSource,
} from "../packages/cli/src/receipts-list";

const receipt = (n: number): ListedReceipt => ({
  id: String(n),
  domain: "anchor.example",
  status: "completed",
  timestamp: 1_700_000_000,
});

function source(total: number) {
  const calls: [number, number][] = [];
  const src: ReceiptPageSource = {
    async page(_domain, cursor, limit) {
      calls.push([cursor, limit]);
      return Array.from({ length: total }, (_, i) => receipt(i)).slice(cursor, cursor + limit);
    },
  };
  return { src, calls };
}

describe("corridor receipts list", () => {
  it("pages until the contract runs out", async () => {
    const { src, calls } = source(25);
    expect(await listReceipts(src, "anchor.example", 100)).toHaveLength(25);
    expect(calls).toEqual([
      [0, 20],
      [20, 20],
    ]);
  });

  it("stops at the limit", async () => {
    const { src, calls } = source(100);
    expect(await listReceipts(src, "anchor.example", 30)).toHaveLength(30);
    expect(calls).toEqual([
      [0, 20],
      [20, 10],
    ]);
  });

  it("decodes a contract record, leaving absent amounts out", () => {
    const r = decodeReceiptRecord({
      id: new Uint8Array([0xab, 0x01]),
      domain: "anchor.example",
      status: "completed",
      timestamp: 1_700_000_000n,
      amount_in: "10.00",
      amount_out: undefined,
    });
    expect(r).toMatchObject({ id: "ab01", amountIn: "10.00", amountOut: undefined });
  });

  it("says so when there are none", () => {
    expect(formatReceiptList("anchor.example", [])).toBe("no receipts for anchor.example");
    expect(formatReceiptList("anchor.example", [receipt(1)])).toContain("2023-11-14T22:13:20");
  });

  it("parses its arguments", () => {
    expect(parseReceiptsArgs(["list", "--anchor", "a.example"])).toMatchObject({
      anchor: "a.example",
      limit: 50,
      network: "testnet",
    });
    expect(parseReceiptsArgs(["list"])).toBeNull();
    expect(parseReceiptsArgs(["list", "--anchor", "a", "--limit", "0"])).toBeNull();
    expect(parseReceiptsArgs(["list", "--anchor", "a", "--nope"])).toBeNull();
  });
});
