import type { Metadata } from "next";
import { TamperSlip } from "@/components/receipt/TamperSlip";
import { TransactionSteps } from "@/components/receipt/TransactionSteps";
import { ReceiptHeader } from "@/components/ReceiptDetail";
import { DEMO_PROMISE, DEMO_STEPS } from "@/lib/demo-steps";
import type { ReceiptPageData } from "@/lib/receipts";
import signed from "../../../../examples/receipt-demo/receipt.json";
import run from "../../../../examples/receipt-demo/run.json";

export const metadata: Metadata = {
  title: "Demonstration receipt: corridor-in-a-box",
  description:
    "A payout receipt signed by the company that paid out. Change one digit and it no longer checks out.",
};

// From the recorded run, so this page opens even when testnet is down. The same receipt
// read live from the contract is at /receipts/<its number>.
const RECEIPT: ReceiptPageData = {
  hash: signed.id,
  anchorDomain: signed.anchorDomain,
  status: "completed",
  provenance: "anchor-signed",
  sent: { amount: run.sent, asset: "USDC" },
  fee: { amount: JSON.parse(signed.body).transaction.amount_fee, asset: "USDC" },
  promised: DEMO_PROMISE,
  delivered: { amount: run.delivered, asset: run.currency },
  fair: null,
  cost: { fair: run.fair, fee: run.fee, margin: run.margin, total: run.total },
  signedAt: new Date(signed.timestamp * 1000).toISOString(),
  isDemonstration: true,
  isFixture: false,
};

export default function DemoReceiptPage() {
  return (
    <div className="flex flex-col gap-8">
      <ReceiptHeader title="A payout receipt nobody can quietly edit">
        <p className="mt-2 max-w-[65ch] text-secondary-text">
          The payment engine, the test USDC, the contract and the exchange rate are real. The
          payout company is a stand-in this project ran, and no reais reached anyone.
        </p>
      </ReceiptHeader>
      <TamperSlip receipt={RECEIPT} signed={signed} contractId={run.contractId}>
        <TransactionSteps steps={DEMO_STEPS} />
        <p className="no-print text-sm text-secondary-text">
          Run the same checks yourself with <code>pnpm demo:receipt</code>.
        </p>
      </TamperSlip>
    </div>
  );
}
