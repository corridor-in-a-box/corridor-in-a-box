import { afterEach, describe, expect, it } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { verifyReceiptSignature } from "@corridor/receipts";
import { startMockAnchor, type MockAnchor } from "../examples/mock-anchor/server";
import { changeOneDigit } from "../examples/receipt-demo/check";
import { figures } from "../examples/receipt-demo/figures";

describe("receipt demo: the figures", () => {
  it("reproduces the worked example in docs/receipts-fair-rate.md", () => {
    // 1 USD = 1,350.00 ARS, as dollars per peso with 14 decimals.
    const price = 10n ** 14n / 1350n;
    const f = figures("200.00", "3.00", "262010.00", price, 14);
    expect(f.fee).toBe("1.50%");
    expect(f.margin).toBe("1.48%");
    expect(f.total).toBe("2.98%");
    expect(Number(f.fair)).toBeCloseTo(265950, 0);
  });

  it("shows a payout above the reference rate as a negative margin", () => {
    expect(figures("10.00", "0.00", "11.00", 10n ** 14n, 14).margin).toBe("-10.00%");
  });
});

describe("receipt demo: changing one digit", () => {
  it("changes only the first digit of amount_out", () => {
    const body =
      '{"amount_in":"20.00","amount_out":"109.11","amount_out_asset":"iso4217:BRL"}';
    expect(changeOneDigit(body)).toBe(body.replace("109.11", "209.11"));
  });

  it("refuses a body with no payout amount", () => {
    expect(() => changeOneDigit('{"amount_in":"20.00"}')).toThrow("no amount_out");
  });
});

describe("mock anchor: a payout in another currency", () => {
  let anchor: MockAnchor | undefined;
  afterEach(async () => {
    await anchor?.close();
  });

  it("quotes it, and signs a status that carries the amounts and the payment hash", async () => {
    const key = Keypair.random();
    anchor = await startMockAnchor({
      signingKey: key,
      quoteFee: "0.20",
      payout: { asset: "iso4217:BRL", rate: "5.5" },
    });
    const post = (path: string, body: unknown) =>
      fetch(`${anchor!.url}${path}`, { method: "POST", body: JSON.stringify(body) });
    const quote = (await (await post("/sep38/quote", { sell_amount: "20.00" })).json()) as {
      buy_amount: string;
    };
    expect(quote.buy_amount).toBe("108.90");

    const opened = await post("/sep31/transactions", { amount: "20.00", receiver_id: "r" });
    const { id } = (await opened.json()) as { id: string };
    const hash = "ab".repeat(32);
    anchor.markReceived(id, hash);
    const url = `${anchor.url}/sep31/transactions/${id}`;
    await fetch(url);
    const res = await fetch(url);
    const body = await res.text();
    expect(JSON.parse(body).transaction).toMatchObject({
      status: "completed",
      amount_in: "20.00",
      amount_out: "108.90",
      amount_out_asset: "iso4217:BRL",
      amount_fee: "0.20",
      stellar_transaction_id: hash,
    });

    const [, t, s] = /^t=(\d+), s=(.+)$/.exec(res.headers.get("signature")!)!;
    const check = (text: string) =>
      verifyReceiptSignature(
        Buffer.from(`${t}.${new URL(anchor!.url).host}.${text}`),
        Buffer.from(s!, "base64"),
        key.publicKey(),
      ).ok;
    expect(check(body)).toBe(true);
    expect(check(changeOneDigit(body))).toBe(false);
  });
});
