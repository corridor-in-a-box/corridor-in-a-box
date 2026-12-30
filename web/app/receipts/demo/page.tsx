import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { ReceiptTamper } from "@/components/ReceiptTamper";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { addressUrl, txUrl } from "@/lib/explorer";
import receipt from "../../../../examples/receipt-demo/receipt.json";
import run from "../../../../examples/receipt-demo/run.json";

export const metadata: Metadata = {
  title: "Demonstration receipt: corridor-in-a-box",
  description:
    "A payout receipt signed by the company that paid out. Change one digit and it no longer checks out.",
};

const TRANSACTIONS = [
  { hash: run.transactions.payment, label: "The payment", result: `${run.sent} USDC` },
  { hash: run.transactions.publish, label: "The receipt, published", result: "Accepted" },
  {
    hash: run.transactions.refusedOneDigitChanged,
    label: "A copy with one digit changed",
    result: "Refused",
  },
  {
    hash: run.transactions.refusedSecondTime,
    label: "The same receipt, sent again",
    result: "Refused",
  },
];

export default function DemoReceiptPage() {
  const figures = [
    { term: "Promised", amount: run.promised, detail: "In the quote, before any money moved." },
    { term: "Delivered", amount: run.delivered, detail: "What the payout company signed for." },
    {
      term: "Fair rate",
      amount: run.fair,
      detail: "At the public rate the contract stored with the receipt.",
    },
  ];
  return (
    <div className="flex flex-col gap-8">
      <div>
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm text-secondary-text hover:underline"
        >
          <ArrowLeft size={14} aria-hidden /> All corridors
        </Link>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold tracking-tight">
            A payout receipt nobody can quietly edit
          </h1>
          <Badge variant="warning">Demonstration, testnet</Badge>
        </div>
        <p className="mt-2 max-w-[65ch] text-sm text-secondary-text">
          The company that pays out signs what it delivered. Real here: the payment engine, the
          test USDC, the contract and the exchange rate. Made up: the payout company and the
          payout. No reais reached anyone.
        </p>
      </div>

      <section aria-labelledby="figures-heading">
        <h2 id="figures-heading" className="sr-only">
          What was promised, delivered and fair
        </h2>
        <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          {figures.map(({ term, amount, detail }) => (
            <Card key={term}>
              <dt className="text-sm font-medium text-secondary-text">{term}</dt>
              <dd className="mt-2 font-mono text-2xl font-semibold tabular-nums text-primary-text">
                {amount} {run.currency}
              </dd>
              <dd className="mt-2 text-xs text-secondary-text">{detail}</dd>
            </Card>
          ))}
        </dl>
        <p className="mt-4 text-sm text-secondary-text">
          Sending {run.sent} USDC cost <strong className="text-primary-text">{run.total}</strong>:{" "}
          {run.fee} in fees and {run.margin} in the exchange rate.
        </p>
      </section>

      <section aria-labelledby="tamper-heading">
        <ReceiptTamper receipt={receipt} contractId={run.contractId} />
      </section>

      <section aria-labelledby="chain-heading">
        <h2 id="chain-heading" className="text-base font-semibold">
          On the network
        </h2>
        <ul className="mt-3 divide-y divide-border border-y border-border text-sm">
          {TRANSACTIONS.map(({ hash, label, result }) => (
            <li key={hash} className="flex flex-wrap items-baseline justify-between gap-x-4 py-3">
              <span>
                {label}: <strong>{result}</strong>
              </span>
              <a
                href={txUrl("testnet", hash)}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-xs text-blue-600 hover:underline"
              >
                {hash.slice(0, 8)}…{hash.slice(-8)}
              </a>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-sm text-secondary-text">
          <a
            href={addressUrl("testnet", run.contractId)}
            target="_blank"
            rel="noreferrer"
            className="text-blue-600 hover:underline"
          >
            Receipts contract
          </a>
          .{" "}
          <Link href={`/receipts/${receipt.id}`} className="text-blue-600 hover:underline">
            See what the contract holds
          </Link>
          . Run the same checks yourself with <code>pnpm demo:receipt</code>.
        </p>
      </section>
    </div>
  );
}
