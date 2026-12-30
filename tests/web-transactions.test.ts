import { describe, expect, it } from "vitest";
import { currencyName, formatMoney, formatWhen } from "../web/lib/money-text";
import {
  stroopsToXlm,
  tellStory,
  toFacts,
  transactionPath,
  type ContractCall,
  type HorizonOperation,
  type HorizonTransaction,
  type ReceiptChecks,
  type ReceiptFacts,
} from "../web/lib/transactions";

const HASH = "4d".repeat(32);
const RECEIPTS = "CRECEIPTS";
const TX: HorizonTransaction = {
  hash: HASH,
  successful: true,
  created_at: "2026-12-24T21:49:04Z",
  ledger: 6425057,
  fee_charged: "100",
  source_account: "GSENDER",
  memo_type: "none",
};
const CALL: HorizonOperation = { type: "invoke_host_function", parameters: [] };

const checks = (
  call: ContractCall | null = null,
  found: Partial<ReceiptFacts> = {},
): ReceiptChecks => ({
  contractId: RECEIPTS,
  decode: () => call,
  inspect: async () => ({
    receiptId: "9b".repeat(32),
    domain: "payouts.example",
    signatureMatches: true,
    published: true,
    ...found,
  }),
});
const submit: ContractCall = { contractId: RECEIPTS, method: "submit", args: [1, 2, 3, 4, 5] };

describe("money and dates as people write them", () => {
  it("uses the currency's own symbol and drops padding, never digits", () => {
    expect(formatMoney("55.25", "BRL")).toBe("R$55.25");
    expect(formatMoney("10.0000000", "stellar:USDC:GISSUER")).toBe("10.00 USDC");
    expect(formatMoney("0.1234567", "XLM")).toBe("0.1234567 XLM");
    expect(formatMoney("12345678901234567.89", "BRL")).toBe("R$12,345,678,901,234,567.89");
    expect(formatMoney("5.64", "BRL per USD")).toBe("5.64 BRL per USD");
  });

  it("names a currency, and only a real one", () => {
    expect(currencyName("iso4217:BRL")).toBe("Brazilian Real");
    expect(currencyName("USDC")).toBeUndefined();
  });

  it("writes dates out", () => {
    expect(formatWhen("2026-12-24T21:49:04Z")).toBe("24 December 2026 at 21:49 UTC");
  });
});

describe("a transaction in plain words", () => {
  it("tells a payment from Horizon's fields", async () => {
    const operation = {
      type: "payment",
      amount: "10.0000000",
      asset_code: "USDC",
      from: "GSENDER",
      to: "GRECEIVER",
    };
    const facts = await toFacts("testnet", TX, [operation], checks());
    expect(tellStory(facts).title).toBe("10.00 USDC was sent");
    expect(facts.networkFee).toBe("0.00001");
    const refused = await toFacts(
      "testnet",
      { ...TX, successful: false },
      [operation],
      checks(),
    );
    expect(tellStory(refused)).toEqual({
      title: "10.00 USDC was not sent",
      body: "The network refused it. No money moved.",
    });
  });

  it("says why a receipt was refused, only when that is known", async () => {
    const title = async (successful: boolean, found: Partial<ReceiptFacts> = {}) =>
      tellStory(await toFacts("testnet", { ...TX, successful }, [CALL], checks(submit, found)))
        .title;
    expect(await title(true)).toBe("A receipt was published");
    expect(await title(false, { signatureMatches: false })).toBe(
      "An altered receipt was refused",
    );
    expect(await title(false)).toBe("A repeated receipt was refused");
    expect(await title(false, { signatureMatches: null, published: null })).toBe(
      "A receipt was refused",
    );
  });

  it("does not trust another contract that also has a submit function", async () => {
    const impostor = checks({ ...submit, contractId: "COTHER" });
    const facts = await toFacts("testnet", TX, [CALL], impostor);
    expect(facts.action).toEqual({ kind: "other", call: "submit", operations: 1 });
  });

  it("claims nothing about a transaction it does not understand", async () => {
    const two = [{ type: "create_account" }, { type: "set_options" }];
    const story = tellStory(await toFacts("testnet", TX, two, checks()));
    expect(story).toEqual({
      title: "This transaction went through",
      body: "A transaction with 2 steps.",
    });
  });

  it("links to this site's own page, keeping the network", () => {
    expect(transactionPath(HASH.toUpperCase())).toBe(`/transactions/${HASH}`);
    expect(transactionPath(HASH, "public")).toBe(`/transactions/${HASH}?network=public`);
  });

  it("converts fees without losing a stroop", () => {
    expect(stroopsToXlm("1331103")).toBe("0.1331103");
    expect(stroopsToXlm("10000000")).toBe("1.00");
  });
});
