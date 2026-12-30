// The recorded run behind the demonstration receipt, as steps a reader can open.

import run from "../../examples/receipt-demo/run.json";
import type { TransactionStep } from "../components/receipt/TransactionSteps";
import { formatMoney } from "./money-text";
import type { ReceiptFigure } from "./receipts";

export const DEMO_STEPS: readonly TransactionStep[] = [
  {
    hash: run.transactions.payment,
    title: `The business sent ${formatMoney(run.sent, "USDC")}`,
    result: "It reached the payout company",
    ok: true,
  },
  {
    hash: run.transactions.publish,
    title: "The payout company’s receipt was published",
    result: "Accepted and stored on Stellar",
    ok: true,
  },
  {
    hash: run.transactions.refusedOneDigitChanged,
    title: "We sent a copy with one digit changed",
    result: "Refused",
    ok: false,
  },
  {
    hash: run.transactions.refusedSecondTime,
    title: "We sent the same receipt again",
    result: "Refused",
    ok: false,
  },
];

/** From the quote, which this project recorded. The contract holds no quote. */
export const DEMO_PROMISE: ReceiptFigure = {
  amount: run.promised,
  asset: run.currency,
  note: "The promised amount comes from the quote this project recorded, not from the contract.",
};
