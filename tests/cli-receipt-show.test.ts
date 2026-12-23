import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryIdempotencyStore } from "@corridor/engine";
import type { Receipt } from "@corridor/receipts";
import { parseReceiptArgs, showReceipt } from "../packages/cli/src/receipt";

const receipt: Receipt = {
  id: "r-1",
  sep: 31,
  anchorDomain: "d.example",
  transactionId: "tx-1",
  kind: "send",
  status: "completed",
  amountIn: { asset: "USDC", amount: "10" },
  provenance: "unsigned",
  evidence: { rawBody: new TextEncoder().encode("{}"), host: "d.example", timestamp: 1 },
};

async function stores(found: Receipt[] = [receipt]) {
  const runs = new InMemoryIdempotencyStore();
  await runs.create({
    idempotencyKey: "p1",
    corridorId: "c",
    state: "completed",
    version: 0,
    transactionId: "tx-1",
    receivingDomain: "d.example",
  });
  return { runs, receipts: { listForTransaction: async () => [...found] } };
}

const show = async (argv: string[], found?: Receipt[]) => {
  const out = vi.spyOn(console, "log").mockImplementation(() => {});
  const err = vi.spyOn(console, "error").mockImplementation(() => {});
  const code = await showReceipt(parseReceiptArgs(argv)!, await stores(found));
  return { code, out: String(out.mock.calls[0]), err: String(err.mock.calls[0]) };
};

afterEach(() => vi.restoreAllMocks());

describe("corridor receipt show", () => {
  it("prints the receipt as text or JSON", async () => {
    const text = await show(["show", "p1"]);
    expect(text.code).toBe(0);
    expect(text.out).toContain("provenance:  unsigned");
    expect(text.out).toContain("amount in:   10 USDC");

    const json = await show(["show", "p1", "--json"]);
    expect(JSON.parse(json.out).evidence.rawBody).toBe("e30=");
  });

  it("fails for an unknown run or a missing receipt", async () => {
    expect((await show(["show", "nope"])).err).toContain('no run "nope"');
    expect(await show(["show", "p1"], [])).toMatchObject({ code: 1 });
  });

  it.each([[], ["list"], ["show"], ["show", "a", "b"], ["show", "a", "--anchor"]])(
    "rejects %j",
    (...argv: string[]) => {
      expect(parseReceiptArgs(argv)).toBeNull();
    },
  );
});
