import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryIdempotencyStore } from "@corridor/engine";
import type { Receipt, ReceiptContractClient } from "@corridor/receipts";
import { parseReceiptArgs, submitReceipt } from "../packages/cli/src/receipt";

const receipt = (provenance: Receipt["provenance"]): Receipt => ({
  id: "r-1",
  sep: 31,
  anchorDomain: "d.example",
  transactionId: "tx-1",
  kind: "send",
  status: "completed",
  provenance,
  evidence: { rawBody: new Uint8Array(3), host: "d.example", timestamp: 1 },
});

async function submit(
  argv: string[],
  client: ReceiptContractClient,
  provenance: Receipt["provenance"] = "anchor-signed",
) {
  const runs = new InMemoryIdempotencyStore();
  await runs.create({
    idempotencyKey: "p1",
    corridorId: "c",
    state: "completed",
    version: 0,
    transactionId: "tx-1",
    receivingDomain: "d.example",
  });
  const receipts = { listForTransaction: async () => [receipt(provenance)] };
  return submitReceipt(parseReceiptArgs(argv)!, { runs, receipts }, client);
}

const client = (ok: boolean) => ({
  submit: vi.fn(async () =>
    ok
      ? { ok: true as const, value: { txHash: "ab" } }
      : { ok: false as const, error: { code: "REJECTED" as const, message: "dup" } },
  ),
});

afterEach(() => vi.restoreAllMocks());
const quiet = () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
};

describe("corridor receipt submit", () => {
  it("publishes, and reports a refusal", async () => {
    quiet();
    expect(await submit(["submit", "p1"], client(true))).toBe(0);
    expect(await submit(["submit", "p1"], client(false))).toBe(1);
  });

  it("sends nothing on a dry run or for an unsigned receipt", async () => {
    quiet();
    const c = client(true);
    expect(await submit(["submit", "p1", "--dry-run"], c)).toBe(0);
    expect(await submit(["submit", "p1"], c, "unsigned")).toBe(1);
    expect(c.submit).not.toHaveBeenCalled();
  });

  it("defaults to testnet and refuses an unknown network or flag", () => {
    expect(parseReceiptArgs(["submit", "p1"])).toMatchObject({ network: "testnet" });
    expect(parseReceiptArgs(["submit", "p1", "--network", "main"])).toBeNull();
    expect(parseReceiptArgs(["show", "p1", "--dry-run"])).toBeNull();
  });
});
